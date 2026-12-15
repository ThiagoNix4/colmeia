// Package keyring: segredos no cofre do sistema operacional (Credential Manager do
// Windows, libsecret via secret-tool no Linux, Keychain no macOS). Nada de chave fica
// em disco do Colmeia, em log ou em resposta — só a forma mascarada.
package keyring

import "errors"

// ErrNotFound: não há segredo com esse nome no cofre.
var ErrNotFound = errors.New("chave não encontrada no cofre do sistema")

// errUnavailable: cofre indisponível (SO sem suporte ou binário ausente).
var errUnavailable = errors.New("cofre do sistema indisponível")
