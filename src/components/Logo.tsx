// Marca da Colmeia: três células de favo, mesmo desenho do assets/icon.svg.
// Usa currentColor (o mel vem do token/CSS do contexto); as duas células de baixo ficam a 35%.
export default function Logo({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 256 256" fill="none" aria-hidden="true" focusable="false">
      <path
        d="M125.0 163.8 L95.6 180.8 L66.1 163.8 L66.1 129.8 L95.6 112.8 L125.0 129.8 Z"
        fill="currentColor"
        fillOpacity="0.35"
        stroke="currentColor"
        strokeWidth="1.25"
        vectorEffect="non-scaling-stroke"
        strokeLinejoin="round"
      />
      <path
        d="M189.9 163.8 L160.4 180.8 L131.0 163.8 L131.0 129.8 L160.4 112.8 L189.9 129.8 Z"
        fill="currentColor"
        fillOpacity="0.35"
        stroke="currentColor"
        strokeWidth="1.25"
        vectorEffect="non-scaling-stroke"
        strokeLinejoin="round"
      />
      <path
        d="M157.4 107.6 L128.0 124.6 L98.6 107.6 L98.6 73.6 L128.0 56.6 L157.4 73.6 Z"
        fill="currentColor"
        stroke="currentColor"
        strokeWidth="1.25"
        vectorEffect="non-scaling-stroke"
        strokeLinejoin="round"
      />
    </svg>
  )
}
