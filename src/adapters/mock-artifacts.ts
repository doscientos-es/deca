import { Buffer } from 'node:buffer'
import type { DeCADocument, DeCALocale } from '../types/deca.types'

const size = 29 // QR version 3-L: 55 data codewords, one block with 15 parity codewords.
const dataLength = 55
const parityLength = 15

function product(x: number, y: number): number {
  let result = 0
  for (; y > 0; y >>>= 1) {
    if (y & 1) result ^= x
    x = (x << 1) ^ ((x & 128) ? 0x11d : 0)
  }
  return result
}

function qrCodewords(text: string): Uint8Array {
  const bytes = Buffer.from(text, 'ascii')
  if (bytes.length > 53) throw new RangeError('La URL del mock excede la capacidad del QR')
  const bits = [0, 1, 0, 0] // Byte mode; the mock verification URL uses ASCII only.
  const appendByte = (byte: number) => {
    for (let i = 7; i >= 0; i--) bits.push((byte >>> i) & 1)
  }
  appendByte(bytes.length)
  bytes.forEach(appendByte)
  bits.push(0, 0, 0, 0)
  for (let pad = 0xec; bits.length < dataLength * 8; pad ^= 0xec ^ 0x11) appendByte(pad)
  const words = new Uint8Array(dataLength + parityLength)
  bits.forEach((bit, i) => { words[i >>> 3] = (words[i >>> 3] ?? 0) | (bit << (7 - (i % 8))) })
  let polynomial = [1]
  for (let i = 0, root = 1; i < parityLength; i++, root = product(root, 2)) {
    polynomial = [...polynomial, 0].map((value, j) => value ^ product(polynomial[j - 1] ?? 0, root))
  }
  const remainder = words.slice()
  for (let i = 0; i < dataLength; i++) {
    const factor = remainder[i] ?? 0
    polynomial.forEach((value, j) => { remainder[i + j] = (remainder[i + j] ?? 0) ^ product(value, factor) })
  }
  words.set(remainder.subarray(dataLength), dataLength)
  return words
}

function mockQr(text: string): ReadonlyArray<Uint8Array> {
  // 0 = unassigned, 1 = light, 2 = dark. Reserve function modules before placing data.
  const matrix = Array.from({ length: size }, () => new Uint8Array(size))
  const set = (x: number, y: number, black: boolean) => {
    const row = matrix[y]
    if (row && x >= 0 && x < size) row[x] = black ? 2 : 1
  }
  for (const [x, y] of [[3, 3], [size - 4, 3], [3, size - 4]] as const) {
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const distance = Math.max(Math.abs(dx), Math.abs(dy))
      set(x + dx, y + dy, distance !== 2 && distance !== 4)
    }
  }
  for (let i = 8; i < size - 8; i++) {
    set(i, 6, i % 2 === 0)
    set(6, i, i % 2 === 0)
  }
  for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
    set(size - 7 + dx, size - 7 + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1)
  }
  const formatBit = (i: number) => Boolean((0x77c4 >>> i) & 1) // ECC L, fixed mask 0.
  for (let i = 0; i <= 5; i++) set(8, i, formatBit(i))
  set(8, 7, formatBit(6))
  set(8, 8, formatBit(7))
  set(7, 8, formatBit(8))
  for (let i = 9; i < 15; i++) set(14 - i, 8, formatBit(i))
  for (let i = 0; i < 8; i++) set(size - 1 - i, 8, formatBit(i))
  for (let i = 8; i < 15; i++) set(8, size - 15 + i, formatBit(i))
  set(8, size - 8, true)

  const words = qrCodewords(text)
  let bit = 0
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) right = 5
    for (let step = 0; step < size; step++) {
      const y = ((right + 1) & 2) === 0 ? size - 1 - step : step
      for (const x of [right, right - 1]) {
        if (matrix[y]?.[x] !== 0) continue
        const dark = ((words[bit >>> 3] ?? 0) >>> (7 - (bit % 8))) & 1
        set(x, y, Boolean(dark) !== ((x + y) % 2 === 0))
        bit++
      }
    }
  }
  return matrix
}

export function mockQrBase64(url: string): string {
  const modules = mockQr(url).flatMap((row, y) => Array.from(row, (cell, x) => cell === 2 ? `M${x + 4},${y + 4}h1v1h-1z` : '')).join('')
  const dimension = size + 8
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dimension} ${dimension}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="white"/><path d="${modules}"/></svg>`
  return Buffer.from(svg).toString('base64')
}

const headings = { ca: 'Document de prova', es: 'Documento de prueba', gl: 'Documento de proba', eu: 'Proba-dokumentua', en: 'Test document' }

export function mockPdf(document: DeCADocument, locale: DeCALocale): ArrayBuffer {
  const text = (value: string) => value.normalize('NFKD').replace(/[^ -~]/g, '').replace(/[\\()]/g, '\\$&')
  const stream = `BT /F1 14 Tf 50 760 Td (${headings[locale]} - DeCA MOCK) Tj 0 -24 Td (${text(document.reference)}) Tj 0 -24 Td (${document.verificationUrl}) Tj ET\n`
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}endstream`,
  ]
  let pdf = '%PDF-1.4\n'
  const offsets = objects.map((object, index) => {
    const offset = pdf.length
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`
    return `${String(offset).padStart(10, '0')} 00000 n \n`
  })
  const xrefOffset = pdf.length
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join('')}trailer\n<< /Root 1 0 R /Size ${objects.length + 1} >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  return new TextEncoder().encode(pdf).buffer
}