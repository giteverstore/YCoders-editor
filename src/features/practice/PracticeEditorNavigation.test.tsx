import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

import { PracticeSectionNavigation } from './PracticeSectionNavigation'

describe('Practice editor section navigation', () => {
  it('shows every authoring section and marks only the active section', () => {
    const html = renderToStaticMarkup(<PracticeSectionNavigation active="languages" onSelect={vi.fn()} />)
    for (const label of ['Overview', 'Problem', 'Examples', 'Constraints &amp; Hints', 'Execution', 'Languages', 'Tests', 'Advanced']) expect(html).toContain(label)
    expect(html.match(/aria-current="page"/g)).toHaveLength(1)
    expect(html).toContain('class="active" aria-current="page">Languages')
  })
})
