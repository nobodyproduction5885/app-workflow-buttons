use crate::native_auth::errors::{NativeAuthError, NativeErrorCode, NativeResult};
use serde_json::Value;

pub fn canonical_json(value: &Value) -> NativeResult<String> {
    let mut output = String::new();
    write_value(value, &mut output)?;
    Ok(output)
}

fn write_value(value: &Value, output: &mut String) -> NativeResult<()> {
    match value {
        Value::Null => output.push_str("null"),
        Value::Bool(value) => output.push_str(if *value { "true" } else { "false" }),
        Value::Number(value) => output.push_str(&value.to_string()),
        Value::String(value) => output.push_str(&serde_json::to_string(value).map_err(|_| {
            NativeAuthError::new(
                NativeErrorCode::InvalidInput,
                "The executable revision contains an unsupported string.",
            )
        })?),
        Value::Array(values) => {
            output.push('[');
            for (index, item) in values.iter().enumerate() {
                if index > 0 {
                    output.push(',');
                }
                write_value(item, output)?;
            }
            output.push(']');
        }
        Value::Object(values) => {
            output.push('{');
            let mut keys = values.keys().collect::<Vec<_>>();
            keys.sort();
            for (index, key) in keys.iter().enumerate() {
                if index > 0 {
                    output.push(',');
                }
                output.push_str(&serde_json::to_string(key).map_err(|_| {
                    NativeAuthError::new(
                        NativeErrorCode::InvalidInput,
                        "The executable revision contains an unsupported object key.",
                    )
                })?);
                output.push(':');
                write_value(&values[*key], output)?;
            }
            output.push('}');
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn recursively_sorts_object_keys_and_preserves_arrays_and_null() {
        let value = json!({
            "z": null,
            "a": {"second": 2, "first": 1},
            "items": [{"b": true, "a": false}, 3]
        });

        assert_eq!(
            canonical_json(&value).expect("canonical JSON"),
            r#"{"a":{"first":1,"second":2},"items":[{"a":false,"b":true},3],"z":null}"#
        );
    }
}
