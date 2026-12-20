//go:build windows

package core

import (
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	modCrypt32             = windows.NewLazySystemDLL("crypt32.dll")
	procCryptProtectData   = modCrypt32.NewProc("CryptProtectData")
	procCryptUnprotectData = modCrypt32.NewProc("CryptUnprotectData")
)

const cryptProtectUIForbidden = 0x1

type dataBlob struct {
	cbData uint32
	pbData *byte
}

// ProtectSecret encrypts sensitive session data with Windows DPAPI (current user scope).
// Refuses plaintext fallback if DPAPI fails.
func ProtectSecret(plaintext []byte) ([]byte, error) {
	if len(plaintext) == 0 {
		return nil, NewError(ErrCodeInvalidArgument, 400, false, "credential", "relogin", "凭据内容为空", nil)
	}
	in := dataBlob{cbData: uint32(len(plaintext)), pbData: &plaintext[0]}
	var out dataBlob
	r, _, err := procCryptProtectData.Call(
		uintptr(unsafe.Pointer(&in)),
		0,
		0,
		0,
		0,
		cryptProtectUIForbidden,
		uintptr(unsafe.Pointer(&out)),
	)
	if r == 0 {
		return nil, NewError(ErrCodeInternal, 500, false, "credential", "check_os", "Windows DPAPI 加密失败，已拒绝明文保存", err)
	}
	defer windows.LocalFree(windows.Handle(unsafe.Pointer(out.pbData)))
	res := make([]byte, out.cbData)
	copy(res, unsafe.Slice(out.pbData, out.cbData))
	return res, nil
}

// UnprotectSecret decrypts DPAPI-protected credential bytes.
func UnprotectSecret(ciphertext []byte) ([]byte, error) {
	if len(ciphertext) == 0 {
		return nil, NewError(ErrCodeAuthRequired, 401, false, "credential", "relogin", "缺少已保存的会话凭据", nil)
	}
	in := dataBlob{cbData: uint32(len(ciphertext)), pbData: &ciphertext[0]}
	var out dataBlob
	r, _, err := procCryptUnprotectData.Call(
		uintptr(unsafe.Pointer(&in)),
		0,
		0,
		0,
		0,
		cryptProtectUIForbidden,
		uintptr(unsafe.Pointer(&out)),
	)
	if r == 0 {
		if errno, ok := err.(syscall.Errno); ok && errno == 0 {
			return nil, NewError(ErrCodeAuthRequired, 401, false, "credential", "relogin", "会话凭据无法解密，请重新授权", nil)
		}
		return nil, NewError(ErrCodeAuthRequired, 401, false, "credential", "relogin", "会话凭据无法解密，请重新授权", err)
	}
	defer windows.LocalFree(windows.Handle(unsafe.Pointer(out.pbData)))
	res := make([]byte, out.cbData)
	copy(res, unsafe.Slice(out.pbData, out.cbData))
	return res, nil
}
