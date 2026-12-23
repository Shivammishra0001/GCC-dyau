import { describe, expect, test } from 'vitest'
import { canonicalCategory, expandCategory, foldCategoryCounts, JOB_CATEGORIES } from './jobCategories.js'

describe('job categories', () => {
  test('maps a legacy free-text value to its canonical category regardless of case', () => {
    expect(canonicalCategory('technology')?.name).toBe('Technology & Digital')
    expect(canonicalCategory(' HR ')?.name).toBe('Corporate Functions')
    expect(canonicalCategory('Hospitality')).toBeNull()
  })

  test('expands a filter to every value of its bucket, lower-cased', () => {
    expect(expandCategory('Technology')).toEqual(expect.arrayContaining(['technology & digital', 'technology', 'it']))
    expect(expandCategory('Hospitality')).toEqual(['hospitality'])
  })

  test('folds raw counts into the full canonical list with zeros and keeps unknown values', () => {
    const out = foldCategoryCounts([{ category: 'Technology', count: 2 }, { category: 'IT', count: 1 }, { category: 'Hospitality', count: 1 }])
    expect(out).toHaveLength(JOB_CATEGORIES.length + 1)
    expect(out[0]).toEqual({ category: 'Technology & Digital', count: 3 })
    expect(out.find((c) => c.category === 'Healthcare & Life Sciences')?.count).toBe(0)
    expect(out.at(-1)).toEqual({ category: 'Hospitality', count: 1 })
  })
})
