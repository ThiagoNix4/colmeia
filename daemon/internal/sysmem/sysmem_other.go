//go:build !windows && !linux

package sysmem

// sem medição nesta plataforma: o monitor e a guarda de RAM ficam inativos.
func trees(roots []int) map[int]float64 {
	out := make(map[int]float64, len(roots))
	for _, r := range roots {
		out[r] = 0
	}
	return out
}

func system() (float64, float64) { return 0, 0 }
