//go:build !windows && !linux && !darwin

package keyring

// Available: sem cofre suportado neste SO.
func Available() bool { return false }

func Set(string, string) error { return errUnavailable }

func Get(string) (string, error) { return "", errUnavailable }

func Delete(string) error { return errUnavailable }
