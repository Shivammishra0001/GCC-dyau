import { describe, expect, test } from 'vitest'
import { currencyDecimals, formatMoney, fromMinor, toMinor } from './money.js'

describe('money in minor units', () => {
  test('knows GCC three-decimal currencies and zero-decimal ones', () => {
    expect(currencyDecimals('INR')).toBe(2)
    expect(currencyDecimals('kwd')).toBe(3)
    expect(currencyDecimals('JPY')).toBe(0)
  })
  test('converts decimal amounts to minor units without floating point drift', () => {
    expect(toMinor('1,250.50', 'INR')).toBe(125050)
    expect(toMinor(0.1, 'AED')).toBe(10)
    expect(toMinor('12.345', 'BHD')).toBe(12345)
    expect(toMinor('7', 'JPY')).toBe(7)
    expect(toMinor('-5.25', 'USD')).toBe(-525)
  })
  test('rejects malformed input and excess precision', () => {
    expect(() => toMinor('abc', 'INR')).toThrow(/Invalid amount/)
    expect(() => toMinor('1.234', 'INR')).toThrow(/2 decimal places/)
    expect(() => toMinor('1.5', 'JPY')).toThrow(/0 decimal places/)
  })
  test('round-trips and formats', () => {
    expect(fromMinor(125050, 'INR')).toBe('1250.50')
    expect(fromMinor('5', 'AED')).toBe('0.05')
    expect(fromMinor(12345n, 'KWD')).toBe('12.345')
    expect(fromMinor(-525, 'USD')).toBe('-5.25')
    expect(formatMoney(125050, 'INR')).toBe('INR 1,250.50')
    expect(formatMoney(7, 'JPY', 'en-US')).toBe('JPY 7')
  })
})
