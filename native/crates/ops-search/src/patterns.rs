//! Request-invariant compiled globs; matching semantics remain the byte-wise contract.
use super::*;
use crate::glob::{self, Segment};

/// The caller's entries, expanded and compiled once per request.
pub struct Patterns {
    positive: Vec<Vec<Segment>>,
    negative: Vec<Vec<Segment>>,
    /// Every positive alternative is one non-`**` segment, so no file below a
    /// direct child can match and the walk may prune.
    shallow: bool,
}

impl Patterns {
    /// Compiles every entry, refusing a malformed one before any path is opened.
    ///
    /// `field` is the argument that carried the entries, so the failure names
    /// `pattern[2]` for `ops_glob` and `glob[2]` for `ops_grep`/`ops_replace`.
    pub(crate) fn compile(field: &str, patterns: &[String]) -> Result<Self> {
        let (mut positive, mut negative, mut alternatives) = (Vec::new(), Vec::new(), 0usize);
        for (index, pattern) in patterns.iter().enumerate() {
            let (exclude, body) = pattern
                .strip_prefix('!')
                .map_or((false, pattern.as_str()), |value| (true, value));
            let compiled = glob::compile_entry(field, index, body.trim_start_matches("./"))?;
            alternatives += compiled.len();
            if alternatives > glob::MAX_REQUEST_ALTERNATIVES {
                return Err(glob::Fault::TooManyRequestAlternatives.failure(field, index));
            }
            if exclude {
                negative.extend(compiled);
            } else {
                positive.extend(compiled);
            }
        }
        // Judged on the expanded alternatives, never on the raw text: a group
        // such as `{*.md,src/*.ts}` reaches below its own directory.
        let shallow = !positive.is_empty()
            && positive
                .iter()
                .all(|alternative| matches!(alternative.as_slice(), [Segment::Tokens(_)]));
        Ok(Self {
            positive,
            negative,
            shallow,
        })
    }

    pub fn matches(&self, root: &Path, file: &Path) -> bool {
        if self.positive.is_empty() && self.negative.is_empty() {
            return true;
        }
        let name = relative_display(root, file);
        let value: Vec<_> = name.split('/').collect();
        (self.positive.is_empty()
            || self
                .positive
                .iter()
                .any(|pattern| glob::segments_match(pattern, &value)))
            && !self
                .negative
                .iter()
                .any(|pattern| glob::segments_match(pattern, &value))
    }

    pub fn shallow(&self) -> bool {
        self.shallow
    }
}

#[cfg(test)]
pub(crate) fn test_patterns(items: &[&str]) -> Patterns {
    compile("pattern", items).expect("valid test pattern")
}

#[cfg(test)]
fn compile(field: &str, items: &[&str]) -> Result<Patterns> {
    Patterns::compile(
        field,
        &items
            .iter()
            .map(|item| (*item).to_owned())
            .collect::<Vec<_>>(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The pre-existing matcher, kept verbatim as the reference for every
    /// pattern that carries none of the syntax this module adds.
    fn glob_segments(p: &[&str], v: &[&str]) -> bool {
        if p.is_empty() {
            return v.is_empty();
        }
        if p[0] == "**" {
            return glob_segments(&p[1..], v) || (!v.is_empty() && glob_segments(p, &v[1..]));
        }
        !v.is_empty() && segment_match(p[0], v[0]) && glob_segments(&p[1..], &v[1..])
    }

    fn segment_match(pattern: &str, value: &str) -> bool {
        let (mut pi, mut vi, mut star, mut mark) = (0usize, 0usize, None, 0usize);
        let p = pattern.as_bytes();
        let v = value.as_bytes();
        while vi < v.len() {
            if pi < p.len() && (p[pi] == b'?' || p[pi].eq_ignore_ascii_case(&v[vi])) {
                pi += 1;
                vi += 1;
            } else if pi < p.len() && p[pi] == b'*' {
                star = Some(pi);
                pi += 1;
                mark = vi;
            } else if let Some(s) = star {
                pi = s + 1;
                mark += 1;
                vi = mark;
            } else {
                return false;
            }
        }
        while pi < p.len() && p[pi] == b'*' {
            pi += 1;
        }
        pi == p.len()
    }

    fn original(patterns: &[String], name: &str) -> bool {
        let matches = |pattern: &str| {
            glob_segments(
                &pattern
                    .trim_start_matches("./")
                    .split('/')
                    .collect::<Vec<_>>(),
                &name.split('/').collect::<Vec<_>>(),
            )
        };
        let positive: Vec<_> = patterns
            .iter()
            .filter(|pattern| !pattern.starts_with('!'))
            .collect();
        (positive.is_empty() || positive.iter().any(|pattern| matches(pattern)))
            && !patterns
                .iter()
                .filter_map(|pattern| pattern.strip_prefix('!'))
                .any(matches)
    }

    #[test]
    fn compiled_patterns_match_original_inclusions_exclusions_and_path_segments() {
        let roots = Path::new("corpus");
        let patterns = [
            "",
            "*",
            "**",
            "**/*.ts",
            "./**/*.TS",
            "a/?",
            "!**/test*",
            "!**/*.ts",
            "a/**/b",
            "!!literal",
            "中/*",
        ];
        let paths = [
            "",
            "a",
            "a/b",
            "a/x/b",
            "a/test.ts",
            "test.TS",
            "dir/test.ts",
            "中/文.ts",
            "!literal",
            "a/😀",
            "a/.ts",
        ];
        for first in patterns {
            for second in patterns {
                let input = vec![first.to_owned(), second.to_owned()];
                let compiled = Patterns::compile("pattern", &input).expect("valid pattern");
                for name in paths {
                    assert_eq!(
                        compiled.matches(roots, &roots.join(name)),
                        original(&input, name),
                        "{input:?}: {name}"
                    );
                }
            }
        }
        assert!(test_patterns(&[]).matches(roots, &roots.join("any")));
    }

    #[test]
    fn shallow_is_judged_on_expanded_alternatives() {
        let roots = Path::new("corpus");
        // The regression this issue exists for: the raw text is one segment, the
        // expansion is not, and pruning on the raw text hides `src/*.ts`.
        let deep = test_patterns(&["{*.md,src/*.ts}"]);
        assert!(!deep.shallow());
        assert!(deep.matches(roots, &roots.join("src/main.ts")));
        assert!(deep.matches(roots, &roots.join("README.md")));
        assert!(!deep.matches(roots, &roots.join("src/main.md")));
        assert!(test_patterns(&["{*.md,*.txt}"]).shallow());
        assert!(test_patterns(&["*.md"]).shallow());
        assert!(!test_patterns(&["**/*.md"]).shallow());
        assert!(test_patterns(&["*.md", "!**/*.ts"]).shallow());
        assert!(!test_patterns(&["*.md", "src/*.ts"]).shallow());
        assert!(
            !test_patterns(&["{*,src/*}"]).shallow(),
            "a bare star plus a nested branch"
        );
        assert!(
            test_patterns(&["{,}*.md"]).shallow(),
            "both alternatives are single-segment"
        );
        assert!(!test_patterns(&[]).shallow());
    }

    #[test]
    fn compiles_once_and_reports_the_field_it_was_given() {
        let failure = compile("glob", &["**/{a"]).err().expect("unclosed brace");
        assert_eq!(
            failure.message,
            "glob[0] has an unclosed \"{\" (escape a literal \"{\" as \"\\{\")"
        );
        assert_eq!(&*failure.phase, "preflight");
        assert_eq!(&*failure.effect_state, "none");
        assert!(
            !failure.message.contains("{a"),
            "the entry is not echoed back"
        );
        let second = compile("pattern", &["ok", "[a"])
            .err()
            .expect("unclosed class");
        assert!(
            second.message.starts_with("pattern[1] has an unclosed"),
            "{}",
            second.message
        );
    }

    #[test]
    fn the_request_budget_counts_every_entry_not_only_one() {
        let mut entries = Vec::new();
        for _ in 0..3 {
            entries.push("{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{c,d}".to_owned());
        }
        let failure = Patterns::compile("glob", &entries)
            .err()
            .expect("request budget");
        assert_eq!(failure.code, "INVALID_ARGUMENT");
        assert!(
            failure.message.contains("more than 512 alternatives"),
            "{}",
            failure.message
        );
        assert_eq!(
            &*failure.next_action,
            "Escape a literal \"{\", \"}\", \"[\", \"]\", \",\" or \"\\\" with a backslash, or split the entry into separate array items."
        );
    }
}
