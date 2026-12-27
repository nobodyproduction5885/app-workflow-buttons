use serde::Serialize;
use std::fmt;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum NativeErrorCode {
    AuthorizationRequired,
    NativeConsentDenied,
    ContextMismatch,
    AmbiguousTrigger,
    HotkeyRegistrationDenied,
    HotkeyRegistrationAmbiguous,
    HotkeyRegistrationFailed,
    SessionNotFound,
    SessionExpired,
    SessionCancelled,
    SessionWindowMismatch,
    SessionTokenInvalid,
    CapabilityDenied,
    RevisionMismatch,
    GrantNotFound,
    GrantRevoked,
    GrantMalformed,
    SubjectNotFound,
    SubjectDisabled,
    InvalidInput,
    TargetNotFound,
    TargetAmbiguous,
    Timeout,
    RateLimited,
    PlatformFailure,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeAuthError {
    pub code: NativeErrorCode,
    pub message: String,
}

impl NativeAuthError {
    pub fn new(code: NativeErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    pub fn authorization_required() -> Self {
        Self::new(
            NativeErrorCode::AuthorizationRequired,
            "A valid native execution session is required.",
        )
    }

    pub fn invalid_input() -> Self {
        Self::new(
            NativeErrorCode::InvalidInput,
            "The native command input is invalid.",
        )
    }

    pub fn platform_failure() -> Self {
        Self::new(
            NativeErrorCode::PlatformFailure,
            "The native platform operation failed.",
        )
    }

    pub fn revision_mismatch() -> Self {
        Self::new(
            NativeErrorCode::RevisionMismatch,
            "The executable revision changed.",
        )
    }
}

impl fmt::Display for NativeAuthError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for NativeAuthError {}

pub type NativeResult<T> = Result<T, NativeAuthError>;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serializes_stable_codes_without_native_details() {
        let value = serde_json::to_value(NativeAuthError::new(
            NativeErrorCode::SessionTokenInvalid,
            "The session token is invalid.",
        ))
        .expect("serializable error");

        assert_eq!(value["code"], "SESSION_TOKEN_INVALID");
        assert_eq!(value["message"], "The session token is invalid.");
    }
}
