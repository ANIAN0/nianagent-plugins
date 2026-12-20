//go:build !windows

package core

// ProtectSecret refuses plaintext credential persistence on platforms without DPAPI configured.
func ProtectSecret(_ []byte) ([]byte, error) {
	return nil, NewError(ErrCodeUnsupported, 501, false, "credential", "use_windows", "当前平台未配置凭据保护，已拒绝明文落库", nil)
}

func UnprotectSecret(_ []byte) ([]byte, error) {
	return nil, NewError(ErrCodeUnsupported, 501, false, "credential", "use_windows", "当前平台不支持读取 DPAPI 凭据", nil)
}
