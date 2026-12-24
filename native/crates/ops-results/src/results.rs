//! One bounded result-reference protocol; no second REPL or query language.
use crate::{
    contract::*,
    store::{Store, now},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

#[derive(Serialize, Deserialize)]
struct Record {
    version: u32,
    scope: String,
    root: String,
    root_identity: String,
    expires: u64,
    items: Vec<Value>,
}
const TTL: u64 = 86400;

pub fn referenced_items(store: &Store, request: &Request, id: &str) -> Result<Vec<Value>> {
    if id.starts_with("ref://") {
        return crate::references::referenced_items(request, id);
    }
    Store::validate_id(id)?;
    if !id.starts_with("r-") {
        return Err(Failure::new(
            "INVALID_ARGUMENT",
            "Operation references must be result records",
        ));
    }
    let record: Record = store.read(id)?;
    if record.version != 1
        || record.scope != request.scope
        || record.root != request.root
        || record.root_identity != request.root_identity
    {
        return Err(Failure::new("POLICY_DENIED", "Reference scope mismatch"));
    }
    if record.expires <= now() {
        return Err(Failure::new(
            "REFERENCE_EXPIRED",
            "Result observation expired",
        ));
    }
    Ok(record.items)
}
pub fn run(store: &Store, request: &Request) -> Result<Value> {
    let args: ResultArgs = serde_json::from_value(request.args.clone())?;
    if args.ttl_ms.is_some() {
        return Err(Failure::new(
            "INVALID_ARGUMENT",
            "ttlMs requires the versioned session cache",
        ));
    }
    match args.action.as_str() {
        "put" => {
            if args.id.is_some() {
                return Err(Failure::new("INVALID_ARGUMENT", "put forbids id"));
            }
            let items = args
                .items
                .ok_or_else(|| Failure::new("INVALID_ARGUMENT", "put requires items"))?;
            if items.len() > 10_000 || items.iter().any(|i| !i.is_object()) {
                return Err(Failure::new(
                    "INVALID_ARGUMENT",
                    "put requires at most 10000 objects",
                ));
            }
            let id = format!("r-{}", uuid::Uuid::new_v4());
            let expires = now() + TTL;
            let total = items.len();
            let content_hash = content_hash(&items)?;
            store.save(
                &id,
                &Record {
                    version: 1,
                    scope: request.scope.clone(),
                    root: request.root.clone(),
                    root_identity: request.root_identity.clone(),
                    expires,
                    items,
                },
            )?;
            let mut receipt = json!({
                "id": id,
                "total": total,
                "sourceTotal": total,
                "contentHash": content_hash,
                "expires": expires,
                "complete": total == 0,
                "omitted": total,
            });
            // An empty observation has nothing to page; only non-empty receipts recommend it.
            if total > 0 {
                receipt["nextAction"] =
                    json!("Use page with this id; references grant no filesystem authority.");
            }
            Ok(receipt)
        }
        "page" | "release" => {
            if args.items.is_some() {
                return Err(Failure::new(
                    "INVALID_ARGUMENT",
                    "page/release forbid items",
                ));
            }
            let id = args
                .id
                .as_deref()
                .ok_or_else(|| Failure::new("INVALID_ARGUMENT", "Reference id required"))?;
            Store::validate_id(id)?;
            let (items, expires) = if id.starts_with("j-") {
                let job: Job = store.read(id)?;
                job.authorize(request)?;
                if args.action == "release" {
                    return Err(Failure::new(
                        "INVALID_ARGUMENT",
                        "Job audits are read-only and cannot be released",
                    ));
                }
                (
                    job.items
                        .into_iter()
                        .map(serde_json::to_value)
                        .collect::<std::result::Result<Vec<_>, _>>()?,
                    None,
                )
            } else {
                let record: Record = store.read(id)?;
                if record.version != 1
                    || record.scope != request.scope
                    || record.root != request.root
                    || record.root_identity != request.root_identity
                {
                    return Err(Failure::new(
                        "POLICY_DENIED",
                        "Reference belongs to another scope",
                    ));
                }
                if record.expires <= now() && args.action != "release" {
                    return Err(Failure::new(
                        "REFERENCE_EXPIRED",
                        "Result expired; release it and acquire a new observation",
                    ));
                }
                (record.items, Some(record.expires))
            };
            if args.action == "release" {
                store.release(id)?;
                return Ok(json!({"id":id, "status":"released"}));
            }
            page(items, &args, id, expires)
        }
        _ => Err(Failure::new(
            "INVALID_ARGUMENT",
            "Expected put, page or release",
        )),
    }
}
/** Hash the complete ordered rows, before filtering/projection; never a capability. */
fn content_hash(items: &[Value]) -> Result<String> {
    Ok(format!(
        "sha256:{:x}",
        Sha256::digest(serde_json::to_vec(items)?)
    ))
}
fn page(items: Vec<Value>, args: &ResultArgs, id: &str, expires: Option<u64>) -> Result<Value> {
    let limit = args.limit.unwrap_or(64);
    let budget = args.max_bytes.unwrap_or(16_384);
    if limit == 0
        || limit > 512
        || !(512..=65536).contains(&budget)
        || args
            .fields
            .as_ref()
            .is_some_and(|f| f.len() > 32 || f.iter().any(|s| s.len() > 128))
        || args.equals.as_ref().is_some_and(|e| e.len() > 16)
    {
        return Err(Failure::new(
            "INVALID_ARGUMENT",
            "Invalid quantity or byte budget",
        ));
    }
    let source_total = items.len();
    let content_hash = content_hash(&items)?;
    let filtered: Vec<_> = items
        .into_iter()
        .filter(|item| {
            args.equals
                .as_ref()
                .is_none_or(|filter| filter.iter().all(|(k, v)| item.get(k) == Some(v)))
        })
        .collect();
    let total = filtered.len();
    let start = args.offset.min(total);
    let mut result = Vec::new();
    let mut next = start;
    for item in filtered.into_iter().skip(start).take(limit) {
        let item = if let Some(fields) = &args.fields {
            Value::Object(
                fields
                    .iter()
                    .filter_map(|k| item.get(k).map(|v| (k.clone(), v.clone())))
                    .collect(),
            )
        } else {
            item
        };
        result.push(item);
        let candidate = json!({"id":id,"items":result,"sourceTotal":source_total,"contentHash":content_hash,"expires":expires,"total":total,"nextOffset":next+1,"complete":next+1==total,"omitted":total-(next+1)});
        // Reserve envelope room for host sandbox facts added after transport.
        if serde_json::to_vec(&candidate)?.len() + 128 > budget {
            result.pop();
            if result.is_empty() {
                return Err(Failure::new(
                    "OUTPUT_LIMIT",
                    "One row exceeds page budget; select fewer fields or increase maxBytes",
                ));
            }
            break;
        }
        next += 1;
    }
    Ok(
        json!({"id":id,"items":result,"sourceTotal":source_total,"contentHash":content_hash,"expires":expires,"total":total,"nextOffset":next,"complete":next==total,"omitted":total-next}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use cap_std::{ambient_authority, fs::Dir};

    fn fixture(body: impl FnOnce(&Store, &std::path::Path)) {
        let root = std::fs::canonicalize(std::env::temp_dir())
            .unwrap()
            .join(format!("ops-results-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        {
            let dir = Dir::open_ambient_dir(&root, ambient_authority()).unwrap();
            let store = Store::open(&dir, false).unwrap();
            body(&store, &root);
        }
        std::fs::remove_dir_all(root).unwrap();
    }

    fn request(root: &std::path::Path, args: Value) -> Request {
        serde_json::from_value(json!({
            "root": root.to_string_lossy(),
            "scope": "test-scope",
            "tool": "result",
            "args": args,
        }))
        .unwrap()
    }

    #[test]
    fn empty_put_receipt_matches_a_complete_page_and_keeps_release() {
        fixture(|store, root| {
            let put = run(store, &request(root, json!({"action":"put","items":[]}))).unwrap();
            assert_eq!(put["complete"], json!(true));
            assert_eq!(put["omitted"], json!(0));
            assert_eq!(put["total"], json!(0));
            assert_eq!(put["sourceTotal"], json!(0));
            assert!(put["expires"].as_u64().unwrap() > now());
            assert!(put["contentHash"].as_str().unwrap().starts_with("sha256:"));
            assert!(
                put.get("nextAction").is_none(),
                "an empty receipt must not recommend paging: {put}"
            );
            let id = put["id"].as_str().unwrap();
            assert!(id.starts_with("r-"));
            let page = run(store, &request(root, json!({"action":"page","id":id}))).unwrap();
            assert_eq!(page["complete"], put["complete"]);
            assert_eq!(page["omitted"], put["omitted"]);
            assert_eq!(page["total"], put["total"]);
            assert_eq!(page["contentHash"], put["contentHash"]);
            assert_eq!(page["expires"], put["expires"]);
            assert_eq!(page["items"], json!([]));
            let explicit = run(
                store,
                &request(
                    root,
                    json!({"action":"page","id":id,"offset":0,"limit":1,"maxBytes":512,"fields":["x"]}),
                ),
            )
            .unwrap();
            assert_eq!(explicit["complete"], json!(true));
            assert_eq!(explicit["items"], json!([]));
            let foreign = run(
                store,
                &request(
                    std::path::Path::new("/other"),
                    json!({"action":"page","id":id}),
                ),
            );
            assert_eq!(foreign.unwrap_err().code, "POLICY_DENIED");
            let released = run(store, &request(root, json!({"action":"release","id":id}))).unwrap();
            assert_eq!(released["status"], json!("released"));
        });
    }

    #[test]
    fn non_empty_put_keeps_paging_hint_and_page_semantics() {
        fixture(|store, root| {
            let items = json!([{"n": 1}, {"n": 2}]);
            let put = run(
                store,
                &request(root, json!({"action":"put","items": items})),
            )
            .unwrap();
            assert_eq!(put["complete"], json!(false));
            assert_eq!(put["omitted"], json!(2));
            assert_eq!(put["total"], json!(2));
            assert_eq!(put["sourceTotal"], json!(2));
            assert!(
                put["nextAction"]
                    .as_str()
                    .is_some_and(|text| text.contains("Use page with this id")),
                "a non-empty receipt keeps the paging hint: {put}"
            );
            let id = put["id"].as_str().unwrap();
            let first = run(
                store,
                &request(root, json!({"action":"page","id":id,"limit":1})),
            )
            .unwrap();
            assert_eq!(first["complete"], json!(false));
            assert_eq!(first["omitted"], json!(1));
            assert_eq!(first["nextOffset"], json!(1));
            assert_eq!(first["items"], json!([{"n": 1}]));
            let filtered = run(
                store,
                &request(root, json!({"action":"page","id":id,"equals":{"n":2}})),
            )
            .unwrap();
            assert_eq!(filtered["complete"], json!(true));
            assert_eq!(filtered["total"], json!(1));
            assert_eq!(filtered["omitted"], json!(0));
            assert_eq!(filtered["items"], json!([{"n": 2}]));
            assert_eq!(
                run(store, &request(root, json!({"action":"release","id":id}))).unwrap()["status"],
                json!("released")
            );
        });
    }
}
