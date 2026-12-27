pub mod canonical;
pub mod capabilities;
pub mod consent;
pub mod context;
pub mod db;
pub mod errors;
pub mod revision;
pub mod sessions;

use crate::native_auth::consent::{request_native_consent, ConsentPrompt};
use crate::native_auth::context::{
    capture_matching_target, revalidate_target, ResolvedHotkeyTrigger, TargetWindowIdentity,
};
use crate::native_auth::db::{
    resolve_authorized_hotkey_trigger as resolve_hotkey, verify_authorization,
    AuthorizationExpectation, VerifiedAuthorization,
};
use crate::native_auth::errors::{NativeAuthError, NativeResult};
use crate::native_auth::revision::ButtonModel;
use crate::native_auth::sessions::{
    BeginNativeSessionRequest, BeginNativeSessionResponse, NativeExecutionAuthorization,
    NativeSessionRegistry, NativeSessionStatus, SessionAuthority,
};
use tauri::Manager;

#[tauri::command]
pub async fn begin_authorized_execution_session(
    request: BeginNativeSessionRequest,
    app: tauri::AppHandle,
    window: tauri::Window,
) -> NativeResult<BeginNativeSessionResponse> {
    let window_label = window.label().to_string();
    let worker_app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let registry = worker_app.state::<NativeSessionRegistry>();
        begin_authorized_execution_session_blocking(request, &worker_app, &window_label, &registry)
    })
    .await
    .map_err(|_| NativeAuthError::platform_failure())?
}

fn begin_authorized_execution_session_blocking(
    request: BeginNativeSessionRequest,
    app: &tauri::AppHandle,
    window_label: &str,
    registry: &NativeSessionRegistry,
) -> NativeResult<BeginNativeSessionResponse> {
    begin_authorized_execution_session_with(
        request,
        window_label,
        registry,
        |expectation| verify_authorization(app, expectation),
        capture_matching_target,
        request_native_consent,
        revalidate_target,
    )
}

fn begin_authorized_execution_session_with<Verify, Capture, Consent, Revalidate>(
    request: BeginNativeSessionRequest,
    window_label: &str,
    registry: &NativeSessionRegistry,
    mut verify: Verify,
    mut capture_target: Capture,
    mut consent: Consent,
    mut revalidate: Revalidate,
) -> NativeResult<BeginNativeSessionResponse>
where
    Verify: FnMut(&AuthorizationExpectation) -> NativeResult<VerifiedAuthorization>,
    Capture: FnMut(&ButtonModel) -> NativeResult<Option<TargetWindowIdentity>>,
    Consent: FnMut(&ConsentPrompt) -> NativeResult<()>,
    Revalidate: FnMut(&ButtonModel, Option<TargetWindowIdentity>) -> NativeResult<()>,
{
    // Per-execution TTL is reviewed in the application UI. Reject an invalid
    // supplied value before reserving consent state; retain the legacy
    // 120-second value only for callers that omit it.
    let ttl = match request.requested_ttl_ms {
        Some(ttl) if (1_000..=600_000).contains(&ttl) => ttl,
        Some(_) => return Err(NativeAuthError::invalid_input()),
        None => 120_000,
    };
    registry.reserve(
        &request.execution_id,
        window_label,
        &request.expected_button_id,
    )?;
    let result = (|| {
        let expectation = AuthorizationExpectation {
            expected_button_id: request.expected_button_id.clone(),
            subject_type: request.subject_type,
            subject_id: request.subject_id.clone(),
            expected_revision_hash: request.expected_revision_hash.clone(),
            expected_grant_id: request.expected_grant_id.clone(),
            expected_capabilities: request.expected_capabilities.clone(),
        };
        let before = verify(&expectation)?;
        let target_window = capture_target(&before.button)?;
        registry.bind_pending_authority(
            &request.execution_id,
            &SessionAuthority {
                window_label: window_label.to_string(),
                button_id: before.button.id.clone(),
                target_window,
                subject_type: before.identity.subject_type,
                subject_id: before.identity.subject_id.clone(),
                revision_hash: before.identity.revision_hash.clone(),
                grant_id: before.grant.id.clone(),
                capabilities: before.capabilities.clone(),
                trigger_source: request.trigger_source,
            },
        )?;
        consent(&ConsentPrompt {
            display_name: before.button.title.clone(),
            subject_type: before.identity.subject_type,
            subject_id: before.identity.subject_id.clone(),
            revision_hash: before.identity.revision_hash.clone(),
            capabilities: before.capabilities.clone(),
            trigger_source: request.trigger_source.as_str().to_string(),
            execution_id: request.execution_id.clone(),
            expires_in: std::time::Duration::from_millis(ttl),
        })?;

        // Consent is not authority. Re-read everything after the modal prompt so an
        // edit or revocation during the prompt cannot be raced into a session.
        let after = verify(&expectation)?;
        if before.button.id != after.button.id
            || before.identity.revision_hash != after.identity.revision_hash
            || before.grant.id != after.grant.id
            || before.capabilities != after.capabilities
        {
            return Err(NativeAuthError::revision_mismatch());
        }
        revalidate(&after.button, target_window)?;
        registry.insert(
            &request.execution_id,
            SessionAuthority {
                window_label: window_label.to_string(),
                button_id: after.button.id,
                target_window,
                subject_type: after.identity.subject_type,
                subject_id: after.identity.subject_id,
                revision_hash: after.identity.revision_hash,
                grant_id: after.grant.id,
                capabilities: after.capabilities,
                trigger_source: request.trigger_source,
            },
            Some(ttl),
            request.requested_max_native_calls,
        )
    })();
    if result.is_err() {
        registry.release_reservation(&request.execution_id);
    }
    result
}

#[tauri::command]
pub fn revalidate_authorized_execution_session(
    authorization: NativeExecutionAuthorization,
    window: tauri::Window,
    registry: tauri::State<'_, NativeSessionRegistry>,
) -> NativeResult<NativeSessionStatus> {
    registry.revalidate_current_authority(&authorization, window.label())
}

#[tauri::command]
pub fn resolve_authorized_hotkey_trigger(
    combination: String,
    app: tauri::AppHandle,
) -> NativeResult<ResolvedHotkeyTrigger> {
    resolve_hotkey(&app, &combination)
}

#[tauri::command]
pub fn close_authorized_execution_session(
    authorization: NativeExecutionAuthorization,
    window: tauri::Window,
    registry: tauri::State<'_, NativeSessionRegistry>,
) -> NativeResult<()> {
    registry.close(&authorization, window.label())
}

#[tauri::command]
pub fn cancel_authorized_execution_session(
    authorization: NativeExecutionAuthorization,
    window: tauri::Window,
    registry: tauri::State<'_, NativeSessionRegistry>,
) -> NativeResult<()> {
    registry.cancel(&authorization, window.label())
}

#[tauri::command]
pub fn get_authorized_execution_session_status(
    authorization: NativeExecutionAuthorization,
    window: tauri::Window,
    registry: tauri::State<'_, NativeSessionRegistry>,
) -> NativeResult<NativeSessionStatus> {
    registry.status(&authorization, window.label())
}

pub fn clear_window_sessions(app: &tauri::AppHandle, window_label: &str) {
    if let Some(registry) = app.try_state::<NativeSessionRegistry>() {
        registry.remove_window(window_label);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::native_auth::capabilities::derive_for_subject;
    use crate::native_auth::context::target_window_identity_for_test;
    use crate::native_auth::db::WorkflowCapabilityGrant;
    use crate::native_auth::errors::NativeErrorCode;
    use crate::native_auth::revision::derive_revision;
    use serde_json::json;

    fn verified_fixture() -> VerifiedAuthorization {
        let button = ButtonModel {
            id: "context-button".into(),
            title: "Context button".into(),
            triggers: vec![],
            context: Some(json!({
                "type": "window",
                "match": {"processName": "app.exe", "titleContains": "Target"}
            })),
            workflow: None,
            actions: Some(vec![json!({"type":"delay","ms":25})]),
            is_enabled: Some(true),
        };
        let identity = derive_revision(&button, None).expect("revision");
        let capabilities = derive_for_subject(&button, None).expect("capabilities");
        let grant = WorkflowCapabilityGrant {
            schema_version: 1,
            id: "grant".into(),
            subject_type: identity.subject_type,
            subject_id: identity.subject_id.clone(),
            revision_hash: identity.revision_hash.clone(),
            capabilities: capabilities.clone(),
            approved_at: "2026-07-25T00:00:00.000Z".into(),
            source: "local-user".into(),
            revoked_at: None,
        };
        VerifiedAuthorization {
            button,
            identity,
            capabilities,
            grant,
        }
    }

    fn request_for(
        verified: &VerifiedAuthorization,
        execution_id: &str,
    ) -> BeginNativeSessionRequest {
        BeginNativeSessionRequest {
            execution_id: execution_id.into(),
            expected_button_id: verified.button.id.clone(),
            subject_type: verified.identity.subject_type,
            subject_id: verified.identity.subject_id.clone(),
            expected_revision_hash: verified.identity.revision_hash.clone(),
            expected_grant_id: verified.grant.id.clone(),
            expected_capabilities: verified.capabilities.clone(),
            trigger_source: sessions::TriggerSource::ButtonList,
            requested_ttl_ms: Some(10_000),
            requested_max_native_calls: Some(2),
        }
    }

    #[test]
    fn rejects_invalid_supplied_ttl_before_authorization_or_native_consent() {
        for ttl in [0, 999, 600_001] {
            let verified = verified_fixture();
            let mut request = request_for(&verified, &format!("invalid-ttl-{ttl}"));
            request.requested_ttl_ms = Some(ttl);
            let registry = NativeSessionRegistry::default();
            let mut verify_calls = 0;
            let mut consent_calls = 0;

            let error = begin_authorized_execution_session_with(
                request,
                "main",
                &registry,
                |_| {
                    verify_calls += 1;
                    Ok(verified.clone())
                },
                |_| Ok(None),
                |_| {
                    consent_calls += 1;
                    Ok(())
                },
                |_, _| Ok(()),
            )
            .expect_err("invalid ttl");

            assert_eq!(error.code, NativeErrorCode::InvalidInput);
            assert_eq!(verify_calls, 0);
            assert_eq!(consent_calls, 0);
        }
    }

    #[test]
    fn context_mismatch_denies_before_native_consent() {
        let verified = verified_fixture();
        let request = request_for(&verified, "pre-consent-context-mismatch");
        let registry = NativeSessionRegistry::default();
        let mut prompt_count = 0;

        let error = begin_authorized_execution_session_with(
            request,
            "main",
            &registry,
            |_| Ok(verified.clone()),
            |_| {
                Err(NativeAuthError::new(
                    NativeErrorCode::ContextMismatch,
                    "context mismatch",
                ))
            },
            |_| {
                prompt_count += 1;
                Ok(())
            },
            |_, _| Ok(()),
        )
        .expect_err("context mismatch");

        assert_eq!(error.code, NativeErrorCode::ContextMismatch);
        assert_eq!(prompt_count, 0);
    }

    #[test]
    fn target_change_after_consent_creates_no_session() {
        let verified = verified_fixture();
        let request = request_for(&verified, "post-consent-context-race");
        let registry = NativeSessionRegistry::default();
        let target = target_window_identity_for_test(42, 7, 8);
        let mut prompt_count = 0;
        let mut verify_count = 0;

        let error = begin_authorized_execution_session_with(
            request,
            "main",
            &registry,
            |_| {
                verify_count += 1;
                Ok(verified.clone())
            },
            |_| Ok(Some(target)),
            |_| {
                prompt_count += 1;
                Ok(())
            },
            |_, bound_target| {
                assert_eq!(bound_target, Some(target));
                Err(NativeAuthError::new(
                    NativeErrorCode::ContextMismatch,
                    "target changed",
                ))
            },
        )
        .expect_err("post-consent target change");

        assert_eq!(error.code, NativeErrorCode::ContextMismatch);
        assert_eq!(verify_count, 2);
        assert_eq!(prompt_count, 1);
        assert_eq!(
            registry
                .status(
                    &NativeExecutionAuthorization {
                        execution_id: "post-consent-context-race".into(),
                        session_token: "not-a-token".into(),
                    },
                    "main",
                )
                .expect_err("no session after race")
                .code,
            NativeErrorCode::SessionNotFound
        );
    }
}
