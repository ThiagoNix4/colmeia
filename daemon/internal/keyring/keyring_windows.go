//go:build windows

package keyring

import (
	"errors"
	"fmt"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

const (
	credTypeGeneric         = 1 // CRED_TYPE_GENERIC
	credPersistLocalMachine = 2 // CRED_PERSIST_LOCAL_MACHINE
)

var (
	advapi32        = windows.NewLazySystemDLL("advapi32.dll")
	procCredWriteW  = advapi32.NewProc("CredWriteW")
	procCredReadW   = advapi32.NewProc("CredReadW")
	procCredDeleteW = advapi32.NewProc("CredDeleteW")
	procCredFree    = advapi32.NewProc("CredFree")
)

// credentialW espelha CREDENTIALW (x64/arm64). A ordem dos campos importa (ABI).
type credentialW struct {
	Flags              uint32
	Type               uint32
	TargetName         *uint16
	Comment            *uint16
	LastWritten        windows.Filetime
	CredentialBlobSize uint32
	CredentialBlob     *byte
	Persist            uint32
	AttributeCount     uint32
	Attributes         uintptr
	TargetAlias        *uint16
	UserName           *uint16
}

// Available: Credential Manager existe em qualquer Windows.
func Available() bool { return true }

// credErr: converte o resultado de uma chamada advapi32 (BOOL) em erro. `lastErr` é o
// GetLastError capturado pelo runtime na mesma thread do syscall (não chamar GetLastError
// separado: o goroutine pode migrar de thread).
func credErr(r1 uintptr, lastErr error) error {
	if r1 != 0 {
		return nil
	}
	if errno, ok := lastErr.(syscall.Errno); ok {
		if errno == windows.ERROR_NOT_FOUND {
			return ErrNotFound
		}
		if errno != 0 {
			return errno
		}
	}
	return errors.New("cofre do sistema")
}

// Set grava o segredo como credencial genérica, persistida por máquina.
func Set(name, secret string) error {
	target, err := windows.UTF16PtrFromString(name)
	if err != nil {
		return err
	}
	user, err := windows.UTF16PtrFromString("colmeia")
	if err != nil {
		return err
	}
	blob := []byte(secret)
	defer func() { // zera o segredo assim que o Windows copiou
		for i := range blob {
			blob[i] = 0
		}
	}()
	var bp *byte
	if len(blob) > 0 {
		bp = &blob[0]
	}
	cred := credentialW{
		Type:               credTypeGeneric,
		TargetName:         target,
		CredentialBlobSize: uint32(len(blob)),
		CredentialBlob:     bp,
		Persist:            credPersistLocalMachine,
		UserName:           user,
	}
	r1, _, e1 := procCredWriteW.Call(uintptr(unsafe.Pointer(&cred)), 0)
	if err := credErr(r1, e1); err != nil {
		return fmt.Errorf("cofre do sistema: %w", err)
	}
	return nil
}

// Get lê o segredo. Ausente → ErrNotFound.
func Get(name string) (string, error) {
	target, err := windows.UTF16PtrFromString(name)
	if err != nil {
		return "", err
	}
	var p *credentialW
	r1, _, e1 := procCredReadW.Call(
		uintptr(unsafe.Pointer(target)),
		uintptr(credTypeGeneric),
		0,
		uintptr(unsafe.Pointer(&p)),
	)
	if err := credErr(r1, e1); err != nil {
		if errors.Is(err, ErrNotFound) {
			return "", ErrNotFound
		}
		return "", fmt.Errorf("cofre do sistema: %w", err)
	}
	defer procCredFree.Call(uintptr(unsafe.Pointer(p)))
	if p == nil || p.CredentialBlob == nil || p.CredentialBlobSize == 0 {
		return "", nil
	}
	raw := unsafe.Slice(p.CredentialBlob, int(p.CredentialBlobSize))
	out := make([]byte, len(raw))
	copy(out, raw)
	return string(out), nil
}

// Delete remove o segredo. Ausente = sucesso (idempotente).
func Delete(name string) error {
	target, err := windows.UTF16PtrFromString(name)
	if err != nil {
		return err
	}
	r1, _, e1 := procCredDeleteW.Call(uintptr(unsafe.Pointer(target)), uintptr(credTypeGeneric), 0)
	if err := credErr(r1, e1); err != nil && !errors.Is(err, ErrNotFound) {
		return fmt.Errorf("cofre do sistema: %w", err)
	}
	return nil
}
