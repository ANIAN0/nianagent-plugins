package core

import "errors"

// Stable machine-readable error codes matching the social API contract.
const (
	ErrCodeInvalidArgument   = "invalid_argument"
	ErrCodeNotFound          = "not_found"
	ErrCodeAuthRequired      = "auth_required"
	ErrCodeRiskPaused        = "risk_paused"
	ErrCodeRateLimited       = "rate_limited"
	ErrCodeSupporterOnly     = "supporter_only"
	ErrCodeSourceUnavailable = "source_unavailable"
	ErrCodeCoverageUnknown   = "coverage_unknown"
	ErrCodeDiskFull          = "disk_full"
	ErrCodeRootOffline       = "root_offline"
	ErrCodePathConflict      = "path_conflict"
	ErrCodeRevisionConflict  = "revision_conflict"
	ErrCodeRequestConflict   = "request_conflict"
	ErrCodeDependencyMissing = "dependency_missing"
	ErrCodeDesktopMissing    = "desktop_missing"
	ErrCodeManifestUncertain = "manifest_uncertain"
	ErrCodeUnsupported       = "unsupported"
	ErrCodeInternal          = "internal"
)

// Error is a structured domain error with HTTP status mapping.
type Error struct {
	Code      string `json:"code"`
	Scope     string `json:"scope,omitempty"`
	Retryable bool   `json:"retryable"`
	RetryAt   string `json:"retryAt,omitempty"`
	Action    string `json:"action,omitempty"`
	Message   string `json:"message"`
	Status    int    `json:"-"`
	Cause     error  `json:"-"`
}

func (e *Error) Error() string {
	if e.Cause != nil {
		return e.Message + ": " + e.Cause.Error()
	}
	return e.Message
}

func (e *Error) Unwrap() error { return e.Cause }

func NewError(code string, status int, retryable bool, scope, action, message string, cause error) *Error {
	return &Error{
		Code:      code,
		Scope:     scope,
		Retryable: retryable,
		Action:    action,
		Message:   message,
		Status:    status,
		Cause:     cause,
	}
}

func AsError(err error) *Error {
	if err == nil {
		return nil
	}
	var ce *Error
	if errors.As(err, &ce) {
		return ce
	}
	return NewError(ErrCodeInternal, 500, false, "system", "retry", err.Error(), err)
}
