//! Byte-wise glob compilation and matching shared by `glob`, `grep` and `replace`.
//!
//! One [`Patterns`](crate::patterns::Patterns) is compiled per request, before
//! any path is opened, so a malformed entry fails the whole call instead of
//! matching nothing. Matching allocates nothing: a segment is a list of byte
//! tokens, `?` and each character class consume exactly one byte, and case
//! folding is ASCII-only, so non-ASCII names need `*`.
use super::*;

/// Most alternatives one array entry may expand to.
const MAX_ALTERNATIVES: usize = 256;
/// Most alternatives one request may compile, across every entry.
pub(crate) const MAX_REQUEST_ALTERNATIVES: usize = 512;
/// Local result: a [`Fault`] only becomes a [`Failure`] once it names the
/// argument that carried it, so the compilation steps use their own error.
type Outcome<T> = std::result::Result<T, Fault>;
/// Advice carried by every malformed-pattern failure.
const NEXT_ACTION: &str = "Escape a literal \"{\", \"}\", \"[\", \"]\", \",\" or \"\\\" with a backslash, or split the entry into separate array items.";

/// Why an entry could not be compiled.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Fault {
    /// A `{` that no `}` closes.
    UnclosedBrace,
    /// A `[` that no `]` closes.
    UnclosedClass,
    /// A range whose high byte sorts below its low byte, with its source text.
    InvalidRange(String),
    /// A final `\` that escapes nothing.
    DanglingEscape,
    /// One entry expanded past [`MAX_ALTERNATIVES`].
    TooManyAlternatives,
    /// The request expanded past [`MAX_REQUEST_ALTERNATIVES`].
    TooManyRequestAlternatives,
}

impl Fault {
    /// A failure that names the field and index the caller sent, so the message
    /// can be acted on without guessing which array entry is wrong.
    pub(crate) fn failure(&self, field: &str, index: usize) -> Failure {
        let message = match self {
            Self::UnclosedBrace => format!(
                "{field}[{index}] has an unclosed \"{{\" (escape a literal \"{{\" as \"\\{{\")"
            ),
            Self::UnclosedClass => format!("{field}[{index}] has an unclosed \"[\""),
            Self::InvalidRange(range) => {
                format!("{field}[{index}] has an invalid character range \"{range}\"")
            }
            Self::DanglingEscape => format!("{field}[{index}] ends with a dangling \"\\\""),
            Self::TooManyAlternatives => format!(
                "{field}[{index}] expands to more than {MAX_ALTERNATIVES} alternatives; split it into separate array items"
            ),
            Self::TooManyRequestAlternatives => format!(
                "{field}[{index}] would make the request expand to more than {MAX_REQUEST_ALTERNATIVES} alternatives; split it into separate array items"
            ),
        };
        let mut failure = Failure::new("INVALID_ARGUMENT", message);
        failure.next_action = NEXT_ACTION.into();
        failure
    }
}

/// One path segment of one expanded alternative.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Segment {
    /// `**`: zero or more whole path segments.
    Recursive,
    /// Byte tokens matched against a single name.
    Tokens(Vec<Token>),
}

/// One step of a segment match.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Token {
    /// A literal byte, compared ASCII case-insensitively.
    Byte(u8),
    /// `?`: exactly one byte.
    Any,
    /// `*`: any number of bytes, including none.
    Star,
    /// `[abc]`, `[a-z]`, `[!abc]` or `[^abc]`: one byte from the set.
    Class(Class),
}

/// A compiled character class.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Class {
    negated: bool,
    ranges: Vec<(u8, u8)>,
}

/// Expands one entry and compiles each alternative into path segments.
///
/// `!` is stripped and `./` normalized by the caller, so `body` is exactly the
/// pattern that participates in matching.
pub(crate) fn compile_entry(field: &str, index: usize, body: &str) -> Result<Vec<Vec<Segment>>> {
    let body = body.as_bytes();
    let mut limit = MAX_ALTERNATIVES;
    check_dangling(body)
        .and_then(|()| expand(body, &mut limit))
        .and_then(|alternatives| {
            alternatives
                .iter()
                .map(|alternative| compile_alternative(alternative))
                .collect()
        })
        .map_err(|fault| fault.failure(field, index))
}

fn compile_alternative(alternative: &[u8]) -> Outcome<Vec<Segment>> {
    alternative
        .split(|byte| *byte == b'/')
        .map(compile_segment)
        .collect()
}

fn compile_segment(segment: &[u8]) -> Outcome<Segment> {
    if segment == b"**" {
        return Ok(Segment::Recursive);
    }
    let mut tokens = Vec::with_capacity(segment.len());
    let mut position = 0;
    while position < segment.len() {
        match segment[position] {
            b'*' => {
                tokens.push(Token::Star);
                position += 1;
            }
            b'?' => {
                tokens.push(Token::Any);
                position += 1;
            }
            b'\\' if position + 1 < segment.len() => {
                tokens.push(Token::Byte(segment[position + 1]));
                position += 2;
            }
            // A final escape is refused before expansion; only an escaped `/`,
            // which no name segment can contain, reaches this arm as a byte.
            b'\\' => {
                tokens.push(Token::Byte(b'\\'));
                position += 1;
            }
            b'[' => {
                let (class, next) = compile_class(segment, position)?;
                tokens.push(Token::Class(class));
                position = next;
            }
            byte => {
                tokens.push(Token::Byte(byte));
                position += 1;
            }
        }
    }
    Ok(Segment::Tokens(tokens))
}

fn compile_class(segment: &[u8], start: usize) -> Outcome<(Class, usize)> {
    let mut position = start + 1;
    let mut negated = false;
    if position < segment.len() && matches!(segment[position], b'!' | b'^') {
        negated = true;
        position += 1;
    }
    let mut ranges = Vec::new();
    // A `]` in first position is a literal member, so `[]]` is a class of one.
    let mut first = true;
    loop {
        if position >= segment.len() {
            return Err(Fault::UnclosedClass);
        }
        if segment[position] == b']' && !first {
            return Ok((Class { negated, ranges }, position + 1));
        }
        let member = position;
        let (low, next) = class_byte(segment, position)?;
        position = next;
        first = false;
        if position + 1 < segment.len()
            && segment[position] == b'-'
            && segment[position + 1] != b']'
        {
            let (high, next) = class_byte(segment, position + 1)?;
            if high < low {
                return Err(Fault::InvalidRange(
                    String::from_utf8_lossy(&segment[member..next]).into_owned(),
                ));
            }
            ranges.push((low, high));
            position = next;
        } else {
            ranges.push((low, low));
        }
    }
}

/// One class member: the byte itself, or the byte a backslash escapes.
fn class_byte(segment: &[u8], position: usize) -> Outcome<(u8, usize)> {
    match segment[position] {
        b'\\' if position + 1 < segment.len() => Ok((segment[position + 1], position + 2)),
        b'\\' => Err(Fault::DanglingEscape),
        byte => Ok((byte, position + 1)),
    }
}

/// Whether the pattern's segments select the value's segments.
pub(crate) fn segments_match(pattern: &[Segment], value: &[&str]) -> bool {
    if pattern.is_empty() {
        return value.is_empty();
    }
    if pattern[0] == Segment::Recursive {
        return segments_match(&pattern[1..], value)
            || (!value.is_empty() && segments_match(pattern, &value[1..]));
    }
    !value.is_empty()
        && segment_match(&pattern[0], value[0])
        && segments_match(&pattern[1..], &value[1..])
}

/// Greedy byte-wise match with backtracking to the last `*`, as before `?` grew
/// companions: only `*` can consume an unknown number of bytes.
fn segment_match(segment: &Segment, value: &str) -> bool {
    let Segment::Tokens(tokens) = segment else {
        return false;
    };
    let value = value.as_bytes();
    let (mut token, mut byte, mut star, mut mark) = (0usize, 0usize, None, 0usize);
    while byte < value.len() {
        let consumed = match tokens.get(token) {
            Some(Token::Star) => {
                star = Some(token);
                token += 1;
                mark = byte;
                true
            }
            Some(step) if step.matches(value[byte]) => {
                token += 1;
                byte += 1;
                true
            }
            _ => false,
        };
        if consumed {
            continue;
        }
        match star {
            Some(position) => {
                token = position + 1;
                mark += 1;
                byte = mark;
            }
            None => return false,
        }
    }
    while tokens.get(token) == Some(&Token::Star) {
        token += 1;
    }
    token == tokens.len()
}

impl Token {
    fn matches(&self, byte: u8) -> bool {
        match self {
            Self::Byte(expected) => expected.eq_ignore_ascii_case(&byte),
            Self::Any | Self::Star => true,
            Self::Class(class) => class.matches(byte),
        }
    }
}

impl Class {
    fn matches(&self, byte: u8) -> bool {
        // Case folding is ASCII-only, matching the literal comparison next to it.
        let folded = [byte, byte.to_ascii_lowercase(), byte.to_ascii_uppercase()];
        let hit = self.ranges.iter().any(|&(low, high)| {
            folded
                .iter()
                .any(|candidate| low <= *candidate && *candidate <= high)
        });
        hit != self.negated
    }
}

/// Refuses a final `\` before expansion, so the message names the entry rather
/// than whichever alternative happened to drop the byte.
fn check_dangling(bytes: &[u8]) -> Outcome<()> {
    let mut position = 0;
    while position < bytes.len() {
        match bytes[position] {
            b'\\' => {
                position += 2;
                if position > bytes.len() {
                    return Err(Fault::DanglingEscape);
                }
            }
            b'[' => position = class_end(bytes, position).map_or(position + 1, |end| end + 1),
            _ => position += 1,
        }
    }
    Ok(())
}

/// The first `{...}` group outside every class and escape, if there is one.
struct Group<'a> {
    start: usize,
    end: usize,
    branches: Vec<&'a [u8]>,
}

fn find_group(bytes: &[u8]) -> Outcome<Option<Group<'_>>> {
    let mut position = 0;
    while position < bytes.len() {
        match bytes[position] {
            b'\\' => position += 2,
            // An unclosed class is the tokenizer's fault to report; nothing after
            // it can be proven to be outside a class, so stop looking for groups.
            b'[' => match class_end(bytes, position) {
                Some(end) => position = end + 1,
                None => return Ok(None),
            },
            b'{' => {
                let end = matching_brace(bytes, position)?;
                return Ok(Some(Group {
                    start: position,
                    end,
                    branches: branches(&bytes[position + 1..end])?,
                }));
            }
            _ => position += 1,
        }
    }
    Ok(None)
}

/// The `}` that closes the `{` at `start`.
fn matching_brace(bytes: &[u8], start: usize) -> Outcome<usize> {
    let mut depth = 1usize;
    let mut position = start + 1;
    while position < bytes.len() {
        match bytes[position] {
            b'\\' => position += 2,
            b'[' => match class_end(bytes, position) {
                Some(end) => position = end + 1,
                None => return Err(Fault::UnclosedClass),
            },
            b'{' => {
                depth += 1;
                position += 1;
            }
            b'}' => {
                depth -= 1;
                if depth == 0 {
                    return Ok(position);
                }
                position += 1;
            }
            _ => position += 1,
        }
    }
    Err(Fault::UnclosedBrace)
}

/// Splits a group's content at its own top-level commas; a group without one is
/// still a group, so `{a}` is `a` and never the literal text `{a}`.
fn branches(content: &[u8]) -> Outcome<Vec<&[u8]>> {
    let (mut result, mut start, mut depth, mut position) = (Vec::new(), 0usize, 0usize, 0usize);
    while position < content.len() {
        match content[position] {
            b'\\' => position += 2,
            b'[' => match class_end(content, position) {
                Some(end) => position = end + 1,
                None => return Err(Fault::UnclosedClass),
            },
            b'{' => {
                depth += 1;
                position += 1;
            }
            b'}' => {
                depth = depth.saturating_sub(1);
                position += 1;
            }
            b',' if depth == 0 => {
                result.push(&content[start..position]);
                position += 1;
                start = position;
            }
            _ => position += 1,
        }
    }
    result.push(&content[start..]);
    Ok(result)
}

/// Expands groups left to right, counting as it goes: the budget aborts a
/// combinatorial pattern at 257 alternatives instead of after 2^n.
fn expand(bytes: &[u8], limit: &mut usize) -> Outcome<Vec<Vec<u8>>> {
    let Some(group) = find_group(bytes)? else {
        return Ok(vec![bytes.to_vec()]);
    };
    let (prefix, suffix) = (&bytes[..group.start], &bytes[group.end + 1..]);
    let mut result = Vec::new();
    for branch in group.branches {
        let mut joined = Vec::with_capacity(bytes.len());
        joined.extend_from_slice(prefix);
        joined.extend_from_slice(branch);
        joined.extend_from_slice(suffix);
        result.extend(expand(&joined, limit)?);
        if result.len() > *limit {
            return Err(Fault::TooManyAlternatives);
        }
    }
    Ok(result)
}

/// The index of the `]` that closes the class starting at `start`.
fn class_end(bytes: &[u8], start: usize) -> Option<usize> {
    let mut position = start + 1;
    if position < bytes.len() && matches!(bytes[position], b'!' | b'^') {
        position += 1;
    }
    if position < bytes.len() && bytes[position] == b']' {
        position += 1;
    }
    while position < bytes.len() {
        match bytes[position] {
            b'\\' => position += 2,
            b']' => return Some(position),
            _ => position += 1,
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn compiled(body: &str) -> Vec<Vec<Segment>> {
        compile_entry("pattern", 0, body).expect(body)
    }

    fn matches(pattern: &str, name: &str) -> bool {
        let value: Vec<_> = name.split('/').collect();
        compiled(pattern)
            .iter()
            .any(|alternative| segments_match(alternative, &value))
    }

    fn fault(body: &str) -> String {
        let failure = compile_entry("pattern", 0, body).expect_err(body);
        assert_eq!(failure.code, "INVALID_ARGUMENT");
        assert_eq!(&*failure.next_action, NEXT_ACTION);
        failure.message
    }

    #[test]
    fn braces_alternate_including_nested_and_empty_branches() {
        assert!(matches("{a,b}", "a") && matches("{a,b}", "b") && !matches("{a,b}", "c"));
        assert!(matches("{*.md,src/*.ts}", "readme.md"));
        assert!(matches("{*.md,src/*.ts}", "src/main.ts"));
        assert!(!matches("{*.md,src/*.ts}", "src/main.md"));
        // A branch may carry a whole path, so the group spans `/`.
        assert!(matches("{x,y}/f", "x/f") && matches("{x,y}/f", "y/f"));
        assert!(
            matches("src/{a,b}/{c,d}.rs", "src/a/c.rs"),
            "nested with suffix"
        );
        assert!(matches("{a,{b,c}}", "b") && matches("{a,{b,c}}", "c"));
        // One branch is still a group, and an empty branch matches nothing.
        assert!(matches("{a}", "a") && !matches("{a}", "{a}"));
        assert!(matches("{,src/}*.md", "x.md") && matches("{,src/}*.md", "src/x.md"));
        assert!(matches("{a,}", "a") && !matches("{a,}", "b"));
        assert_eq!(compiled("{a,b}").len(), 2);
    }

    #[test]
    fn escapes_and_classes_are_literal_where_the_syntax_needs_them() {
        assert!(matches("\\{a\\}", "{a}"));
        assert!(!matches("\\{a\\}", "a"));
        assert!(matches("a\\,b", "a,b"));
        assert!(matches("\\[x\\]", "[x]"));
        assert!(matches("\\*", "*") && !matches("\\*", "any"));
        assert!(matches("\\\\", "\\"));
        assert!(matches("[]]", "]"));
        assert!(matches("[abc]", "b") && !matches("[abc]", "d"));
        assert!(matches("[!b]", "a") && !matches("[!b]", "b"));
        assert!(matches("[^b]", "a") && !matches("[^b]", "b"));
        assert!(matches("[a-z]", "q"));
        // ASCII case folding applies to classes exactly as to literals.
        assert!(matches("[a-z]", "Q") && matches("[A-Z]", "q"));
        assert!(!matches("[!a-z]", "Q") && matches("[!a-z]", "1"));
        assert!(matches("[-a]", "-") && matches("[a-]", "-"));
        assert!(matches("[\\]]", "]"));
    }

    #[test]
    fn malformed_patterns_name_the_entry_and_carry_advice() {
        assert_eq!(
            fault("{a"),
            "pattern[0] has an unclosed \"{\" (escape a literal \"{\" as \"\\{\")"
        );
        assert_eq!(fault("[a"), "pattern[0] has an unclosed \"[\"");
        assert_eq!(
            fault("[z-a]"),
            "pattern[0] has an invalid character range \"z-a\""
        );
        assert_eq!(fault("a\\"), "pattern[0] ends with a dangling \"\\\"");
    }

    #[test]
    fn the_budget_stops_nested_expansion_before_it_explodes() {
        let mut body = String::new();
        for _ in 0..20 {
            body.push_str("{a,b}");
        }
        assert_eq!(
            compile_entry("glob", 2, &body).err().unwrap().message,
            "glob[2] expands to more than 256 alternatives; split it into separate array items"
        );
        // 256 is allowed; 257 is not.
        let mut fitting = String::new();
        for _ in 0..8 {
            fitting.push_str("{a,b}");
        }
        assert_eq!(compiled(&fitting).len(), 256);
        let mut over = String::new();
        for _ in 0..8 {
            over.push_str("{a,b}");
        }
        over.push_str("{c,d}");
        assert!(compile_entry("pattern", 0, &over).is_err());
    }

    #[test]
    fn a_brace_inside_a_class_is_a_member_not_a_group() {
        assert!(matches("[{]x", "{x"));
        assert!(matches("[{,}]", ","));
        assert_eq!(
            compiled("[{]").len(),
            1,
            "a class never opens an alternative"
        );
    }

    #[test]
    fn recursive_and_literal_double_star_stay_distinct() {
        let value: Vec<_> = "a/b".split('/').collect();
        assert!(segments_match(&compiled("**")[0], &value));
        let literal = compiled("\\*\\*");
        assert_eq!(
            literal[0],
            vec![Segment::Tokens(vec![Token::Byte(b'*'), Token::Byte(b'*')])]
        );
        assert!(!segments_match(&literal[0], &value));
    }
}
