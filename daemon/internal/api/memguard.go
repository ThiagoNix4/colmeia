package api

import (
	"log"
	"math"
	"sort"
	"time"

	"colmeia/daemon/internal/store"
	"colmeia/daemon/internal/sysmem"
	"colmeia/daemon/internal/term"
)

// medição injetável (testes)
var (
	memTrees  = sysmem.Trees
	memSystem = sysmem.System
)

// memIdle: card sob pressão de RAM só hiberna se estiver parado há pelo menos isso.
const memIdle = 30 * time.Second

// memSnap: uma medição: MB por card + RAM do sistema.
type memSnap struct {
	cards        map[string]float64
	avail, total float64
}

// lowMemMB: abaixo disso de RAM livre o sistema está apertado (10% do total, entre 700 MB e 3 GB).
func lowMemMB(total float64) float64 {
	return math.Min(math.Max(total*0.10, 700), 3072)
}

func round1(x float64) float64 { return math.Round(x*10) / 10 }

func (s *Server) measureMem(infos []term.Info) memSnap {
	var roots []int
	byPid := map[int]string{}
	for _, i := range infos {
		if i.Alive && !i.Hibernated && i.Pid > 0 {
			roots = append(roots, i.Pid)
			byPid[i.Pid] = i.ID
		}
	}
	tr := memTrees(roots)
	m := memSnap{cards: make(map[string]float64, len(byPid))}
	for pid, id := range byPid {
		m.cards[id] = round1(tr[pid])
	}
	m.avail, m.total = memSystem()
	return m
}

// memPass: mede, avisa a UI (mem.changed) e, com a RAM apertada, hiberna o agente ocioso
// que mais consome (um por passe; só com hibernação ligada).
func (s *Server) memPass(min int) {
	infos := s.cfg.Term.List()
	m := s.measureMem(infos)
	relieved := ""
	if min > 0 && m.total > 0 && m.avail < lowMemMB(m.total) {
		relieved = s.relieveMem(infos, m.cards)
	}
	ev := Args{"ev": "mem.changed", "cards": m.cards, "availMB": math.Round(m.avail), "totalMB": math.Round(m.total), "lowMB": math.Round(lowMemMB(m.total))}
	if relieved != "" {
		delete(m.cards, relieved)
		ev["relieved"] = relieved
	}
	s.broadcastUI(ev)
}

// relieveMem: escolhe e hiberna o candidato com mais RAM; devolve o id ("" se nenhum).
func (s *Server) relieveMem(infos []term.Info, cards map[string]float64) string {
	t := s.cfg.Term
	s.mu.Lock()
	base := make(map[string]int, len(s.base))
	for k, v := range s.base {
		base[k] = v
	}
	s.mu.Unlock()
	best, bestMB := "", 0.0
	for _, i := range infos {
		if !i.Alive || i.Hibernated || i.Preset == store.ManagerID || !s.isAgent(i) {
			continue
		}
		if time.Since(i.LastActive) < memIdle || store.CardFlag(i.ID, "noHibernate") {
			continue
		}
		if b, ok := base[i.ID]; !ok || t.Descendants(i.ID) > b { // ocupado (ou sem baseline ainda)
			continue
		}
		if cards[i.ID] > bestMB {
			best, bestMB = i.ID, cards[i.ID]
		}
	}
	if best == "" {
		return ""
	}
	if err := t.Hibernate(best); err != nil {
		log.Printf("RAM apertada: hibernar %s: %v", best, err)
		return ""
	}
	s.dropBase(best)
	log.Printf("RAM apertada: %s hibernado (%.0f MB)", best, bestMB)
	return best
}

// memCmd: "mem" (CLI/UI): medição na hora, cards em ordem de consumo.
func (s *Server) memCmd() (any, error) {
	infos := s.cfg.Term.List()
	m := s.measureMem(infos)
	type row struct {
		ID         string  `json:"id"`
		Title      string  `json:"title"`
		MB         float64 `json:"mb"`
		Hibernated bool    `json:"hibernated"`
		Alive      bool    `json:"alive"`
	}
	rows := make([]row, 0, len(infos))
	for _, i := range infos {
		rows = append(rows, row{i.ID, i.Title, m.cards[i.ID], i.Hibernated, i.Alive})
	}
	sort.SliceStable(rows, func(a, b int) bool { return rows[a].MB > rows[b].MB })
	return Args{"cards": rows, "availMB": math.Round(m.avail), "totalMB": math.Round(m.total), "lowMB": math.Round(lowMemMB(m.total))}, nil
}
