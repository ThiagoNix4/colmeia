// Package sysmem mede RAM: árvore de processos de cada card e memória livre do sistema.
package sysmem

// Trees: MB (working set / RSS) da árvore de cada pid raiz (raiz + descendentes).
// Raiz sem processo vira 0; pids desconhecidos não aparecem.
func Trees(roots []int) map[int]float64 {
	if len(roots) == 0 {
		return map[int]float64{}
	}
	return trees(roots)
}

// System: RAM disponível e total do sistema, em MB (0, 0 se não der para medir).
func System() (availMB, totalMB float64) { return system() }

// sumTree: soma rss[p] de p e descendentes (kids: pai → filhos), com limite de profundidade
// e de ciclos (pids reutilizados podem formar laço no snapshot).
func sumTree(kids map[int][]int, rss func(int) float64, root int) float64 {
	seen := map[int]bool{}
	var walk func(p, depth int) float64
	walk = func(p, depth int) float64 {
		if depth > 16 || seen[p] {
			return 0
		}
		seen[p] = true
		n := rss(p)
		for _, c := range kids[p] {
			n += walk(c, depth+1)
		}
		return n
	}
	return walk(root, 0)
}
