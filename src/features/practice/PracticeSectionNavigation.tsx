const practiceSections = ['overview', 'problem', 'examples', 'guidance', 'execution', 'languages', 'tests', 'advanced'] as const
export type PracticeSectionId = typeof practiceSections[number]

const labels: Record<PracticeSectionId, string> = { overview: 'Overview', problem: 'Problem', examples: 'Examples', guidance: 'Constraints & Hints', execution: 'Execution', languages: 'Languages', tests: 'Tests', advanced: 'Advanced' }

export function PracticeSectionNavigation({ active, onSelect }: { active: PracticeSectionId; onSelect: (section: PracticeSectionId) => void }) { return <nav className="practice-authoring-nav" aria-label="Practice authoring sections">{practiceSections.map((section) => <button type="button" key={section} className={active === section ? 'active' : ''} aria-current={active === section ? 'page' : undefined} onClick={() => onSelect(section)}>{labels[section]}</button>)}</nav> }
