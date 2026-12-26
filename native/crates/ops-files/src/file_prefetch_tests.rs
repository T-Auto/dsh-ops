//! Regression tests for bounded prefetch thread reuse inside one batch request.
use super::*;
use std::{
    collections::HashSet,
    sync::{Arc, Barrier, Mutex, mpsc},
    thread::ThreadId,
    time::Duration,
};

fn finish_within<R: Send + 'static>(millis: u64, work: impl FnOnce() -> R + Send + 'static) -> R {
    let (settled, outcome) = mpsc::channel();
    let worker = std::thread::spawn(move || {
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(work));
        let _ = settled.send(result);
    });
    let result = outcome
        .recv_timeout(Duration::from_millis(millis))
        .expect("prefetch work did not finish");
    let _ = worker.join();
    match result {
        Ok(value) => value,
        Err(payload) => std::panic::resume_unwind(payload),
    }
}

#[test]
fn two_reads_start_before_either_finishes_and_results_keep_request_order() {
    let (started, starts) = mpsc::channel();
    let started = Arc::new(Mutex::new(started));
    let (release, released) = mpsc::channel();
    let released = Arc::new(Mutex::new(released));
    let read_started = Arc::clone(&started);
    let read_released = Arc::clone(&released);
    let worker = std::thread::spawn(move || {
        let mut reader = Reader::new(move |path: &str| {
            read_started.lock().unwrap().send(path.to_owned()).unwrap();
            read_released
                .lock()
                .unwrap()
                .recv()
                .map_err(|error| Failure::new("TEST_RELEASE", error))?;
            Ok(path.to_owned())
        });
        reader.load(vec![("first".into(), Ok(())), ("second".into(), Ok(()))])
    });
    let first = starts.recv_timeout(Duration::from_secs(2));
    let second = starts.recv_timeout(Duration::from_secs(2));
    // Always unblock and join even when the scheduling assertion will fail.
    release.send(()).unwrap();
    release.send(()).unwrap();
    let results = worker.join().unwrap();
    assert!(
        first.is_ok() && second.is_ok(),
        "both read operations must start before release"
    );
    assert_eq!(
        results.into_iter().map(Result::unwrap).collect::<Vec<_>>(),
        ["first", "second"]
    );
}

#[test]
fn refused_paths_are_never_read_and_do_not_discard_sibling_results() {
    let mut reader = Reader::new(|path: &str| {
        assert_eq!(path, "allowed");
        Ok(7)
    });
    let results = reader.load(vec![
        (
            "denied".into(),
            Err(Failure::new("CREDENTIAL_DENIED", "fixture")),
        ),
        ("allowed".into(), Ok(())),
    ]);
    assert_eq!(results[0].as_ref().unwrap_err().code, "CREDENTIAL_DENIED");
    assert_eq!(*results[1].as_ref().unwrap(), 7);
}

#[test]
fn a_single_file_read_stays_on_the_caller_thread_without_spawning() {
    let caller = std::thread::current().id();
    let observed = Arc::new(Mutex::new(None));
    let recorded = Arc::clone(&observed);
    let mut reader = Reader::new(move |path: &str| {
        *recorded.lock().unwrap() = Some(std::thread::current().id());
        Ok(path.to_owned())
    });
    let results = reader.load(vec![("only".into(), Ok(()))]);
    assert_eq!(
        results.into_iter().map(Result::unwrap).collect::<Vec<_>>(),
        ["only"]
    );
    assert_eq!(*observed.lock().unwrap(), Some(caller));
    assert_eq!(reader.spawned(), 0);
}

#[test]
fn groups_reuse_two_bounded_threads_and_never_read_ahead() {
    let (spawned, caller, observations, results) = finish_within(5_000, || {
        let caller = std::thread::current().id();
        let barrier = Arc::new(Barrier::new(WIDTH));
        let seen = Arc::new(Mutex::new(Vec::<(usize, ThreadId)>::new()));
        let recorded = Arc::clone(&seen);
        let read_barrier = Arc::clone(&barrier);
        let mut reader = Reader::new(move |path: &str| {
            let index: usize = path.parse().expect("fixture path");
            recorded
                .lock()
                .unwrap()
                .push((index, std::thread::current().id()));
            read_barrier.wait();
            Ok(index)
        });
        let mut results = Vec::new();
        for group in 0..(32 / WIDTH) {
            let authorized = vec![
                ((group * WIDTH).to_string(), Ok(())),
                ((group * WIDTH + 1).to_string(), Ok(())),
            ];
            results.push(reader.load(authorized));
            let observed = seen.lock().unwrap();
            assert_eq!(
                observed.len(),
                (group + 1) * WIDTH,
                "a later group was read before this one completed"
            );
            assert!(
                observed[group * WIDTH..]
                    .iter()
                    .all(|(index, _)| *index / WIDTH == group),
                "a read crossed its authorized group"
            );
        }
        let spawned = reader.spawned();
        let observations = seen.lock().unwrap().clone();
        drop(reader);
        (spawned, caller, observations, results)
    });
    assert_eq!(spawned, 2, "32 files must create at most two read threads");
    assert_eq!(observations.len(), 32);
    let ids: HashSet<ThreadId> = observations.iter().map(|(_, id)| *id).collect();
    assert_eq!(ids.len(), 2, "later groups must reuse the same two threads");
    assert!(
        !ids.contains(&caller),
        "full groups must not fall back to the caller thread"
    );
    for (group, result) in results.iter().enumerate() {
        assert_eq!(
            result
                .iter()
                .map(|item| *item.as_ref().unwrap())
                .collect::<Vec<_>>(),
            [group * WIDTH, group * WIDTH + 1]
        );
    }
}

#[test]
fn early_stop_does_not_read_ahead_and_joins_workers() {
    let (observations, spawned, caller) = finish_within(2_000, || {
        let caller = std::thread::current().id();
        let seen = Arc::new(Mutex::new(Vec::<(String, ThreadId)>::new()));
        let recorded = Arc::clone(&seen);
        let mut reader = Reader::new(move |path: &str| {
            recorded
                .lock()
                .unwrap()
                .push((path.to_owned(), std::thread::current().id()));
            Ok(path.to_owned())
        });
        let first = reader.load(vec![("first".into(), Ok(())), ("second".into(), Ok(()))]);
        assert_eq!(
            first.into_iter().map(Result::unwrap).collect::<Vec<_>>(),
            ["first", "second"]
        );
        let spawned = reader.spawned();
        drop(reader);
        let observations = seen.lock().unwrap().clone();
        (observations, spawned, caller)
    });
    assert_eq!(spawned, 2);
    let mut paths: Vec<&str> = observations.iter().map(|(path, _)| path.as_str()).collect();
    paths.sort_unstable();
    assert_eq!(
        paths,
        ["first", "second"],
        "a stopped batch must not read beyond its last group"
    );
    let ids: HashSet<ThreadId> = observations.iter().map(|(_, id)| *id).collect();
    assert_eq!(ids.len(), 2);
    assert!(!ids.contains(&caller));
}

#[test]
fn panicking_read_is_isolated_and_later_groups_reuse_the_bounded_workers() {
    let (first, second, spawned, seen, caller) = finish_within(3_000, || {
        let caller = std::thread::current().id();
        let seen = Arc::new(Mutex::new(Vec::<ThreadId>::new()));
        let recorded = Arc::clone(&seen);
        let mut reader = Reader::new(move |path: &str| {
            recorded.lock().unwrap().push(std::thread::current().id());
            if path == "boom" {
                panic!("fixture read panic");
            }
            Ok(path.to_owned())
        });
        let first = reader.load(vec![("boom".into(), Ok(())), ("kept".into(), Ok(()))]);
        let second = reader.load(vec![("after-a".into(), Ok(())), ("after-b".into(), Ok(()))]);
        let spawned = reader.spawned();
        let seen = seen.lock().unwrap().clone();
        (first, second, spawned, seen, caller)
    });
    assert_eq!(
        first[0].as_ref().unwrap_err().code,
        "EXECUTOR_UNAVAILABLE",
        "a panicking read must fail only its own item"
    );
    assert_eq!(first[1].as_ref().unwrap(), "kept");
    assert_eq!(second[0].as_ref().unwrap(), "after-a");
    assert_eq!(second[1].as_ref().unwrap(), "after-b");
    assert_eq!(
        spawned, 2,
        "a failed worker is not replaced by a new thread"
    );
    assert_eq!(seen.len(), 4);
    let ids: HashSet<ThreadId> = seen.iter().copied().collect();
    assert_eq!(
        ids.len(),
        2,
        "both bounded workers stay alive after one read panics"
    );
    assert!(
        !seen.contains(&caller),
        "a later group must be served by a bounded worker, not by the caller or a lost slot"
    );
}

#[test]
fn read_errors_are_isolated_in_order_across_groups() {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let recorded = Arc::clone(&seen);
    let mut reader = Reader::new(move |path: &str| {
        recorded.lock().unwrap().push(path.to_owned());
        if path.starts_with("bad") {
            return Err(Failure::new("FIXTURE", path));
        }
        Ok(path.to_owned())
    });
    let first = reader.load(vec![("bad-a".into(), Ok(())), ("good-b".into(), Ok(()))]);
    let second = reader.load(vec![("good-c".into(), Ok(())), ("bad-d".into(), Ok(()))]);
    assert_eq!(first[0].as_ref().unwrap_err().message, "bad-a");
    assert_eq!(first[1].as_ref().unwrap(), "good-b");
    assert_eq!(second[0].as_ref().unwrap(), "good-c");
    assert_eq!(second[1].as_ref().unwrap_err().message, "bad-d");
    assert_eq!(seen.lock().unwrap().len(), 4);
    assert_eq!(reader.spawned(), 2);
}
