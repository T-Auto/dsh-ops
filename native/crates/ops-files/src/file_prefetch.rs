//! Reuses at most two bounded read threads across the groups of one request.
use super::*;
use std::sync::{Arc, mpsc};

pub(super) const WIDTH: usize = 2;

struct Job<T> {
    path: String,
    permitted: Result<()>,
    reply: mpsc::SyncSender<Result<T>>,
}

enum Slot<T> {
    Unspawned,
    Ready(mpsc::Sender<Job<T>>),
    Unavailable,
}

/// Two lazily spawned read threads reused by every full group of one request.
pub(super) struct Reader<T, F> {
    read: Arc<F>,
    slots: Vec<Slot<T>>,
    handles: Vec<std::thread::JoinHandle<()>>,
    #[cfg(test)]
    spawned: usize,
}

impl<T, F> Reader<T, F>
where
    T: Send + 'static,
    F: Fn(&str) -> Result<T> + Send + Sync + 'static,
{
    pub(super) fn new(read: F) -> Self {
        Self {
            read: Arc::new(read),
            slots: (0..WIDTH).map(|_| Slot::Unspawned).collect(),
            handles: Vec::new(),
            #[cfg(test)]
            spawned: 0,
        }
    }

    pub(super) fn load(&mut self, authorized: Vec<(String, Result<()>)>) -> Vec<Result<T>> {
        assert!(authorized.len() <= WIDTH);
        if authorized.len() < 2 {
            return authorized
                .into_iter()
                .map(|(path, permitted)| permitted.and_then(|()| (self.read)(&path)))
                .collect();
        }
        self.ensure_workers();
        let mut receivers = Vec::with_capacity(WIDTH);
        let mut inline = Vec::with_capacity(WIDTH);
        for (index, (path, permitted)) in authorized.into_iter().enumerate() {
            let (reply, receiver) = mpsc::sync_channel(1);
            let mut job = Some(Job {
                path,
                permitted,
                reply,
            });
            let mut dispatched = false;
            let mut worker_exited = false;
            if let Slot::Ready(sender) = &mut self.slots[index] {
                match sender.send(job.take().expect("job is present")) {
                    Ok(()) => dispatched = true,
                    Err(error) => {
                        job = Some(error.0);
                        worker_exited = true;
                    }
                }
            }
            if worker_exited {
                self.slots[index] = Slot::Unavailable;
            }
            if dispatched {
                receivers.push(Some(receiver));
            } else {
                let job = job.take().expect("job is present");
                inline.push((index, job.path, job.permitted));
                receivers.push(None);
            }
        }
        let mut outcomes: Vec<Option<Result<T>>> = (0..receivers.len()).map(|_| None).collect();
        for (index, path, permitted) in inline {
            outcomes[index] = Some(permitted.and_then(|()| (self.read)(&path)));
        }
        for (index, receiver) in receivers.into_iter().enumerate() {
            if let Some(receiver) = receiver {
                outcomes[index] = Some(receiver.recv().unwrap_or_else(|_| {
                    Err(Failure::new(
                        "EXECUTOR_UNAVAILABLE",
                        "File read thread failed",
                    ))
                }));
            }
        }
        outcomes
            .into_iter()
            .map(|outcome| outcome.expect("every read has an outcome"))
            .collect()
    }

    fn ensure_workers(&mut self) {
        if !self
            .slots
            .iter()
            .all(|slot| matches!(slot, Slot::Unspawned))
        {
            return;
        }
        for index in 0..WIDTH {
            let (jobs, incoming) = mpsc::channel::<Job<T>>();
            let read = Arc::clone(&self.read);
            match std::thread::Builder::new()
                .name("ops-file-read".into())
                .spawn(move || {
                    for job in incoming {
                        let Job {
                            path,
                            permitted,
                            reply,
                        } = job;
                        // A panic belongs to this read alone. Catching it here keeps the
                        // worker's channel alive, so a later group is never dropped into a
                        // receiver that is unwinding and never silently retried.
                        let outcome =
                            std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                                permitted.and_then(|()| read(&path))
                            }));
                        let _ = reply.send(outcome.unwrap_or_else(|_| {
                            Err(Failure::new(
                                "EXECUTOR_UNAVAILABLE",
                                "File read thread failed",
                            ))
                        }));
                    }
                }) {
                Ok(handle) => {
                    self.slots[index] = Slot::Ready(jobs);
                    self.handles.push(handle);
                    #[cfg(test)]
                    {
                        self.spawned += 1;
                    }
                }
                Err(_) => self.slots[index] = Slot::Unavailable,
            }
        }
    }

    #[cfg(test)]
    fn spawned(&self) -> usize {
        self.spawned
    }
}

impl<T, F> Drop for Reader<T, F> {
    fn drop(&mut self) {
        self.slots.clear();
        for handle in self.handles.drain(..) {
            let _ = handle.join();
        }
    }
}

#[cfg(test)]
#[path = "file_prefetch_tests.rs"]
mod tests;
