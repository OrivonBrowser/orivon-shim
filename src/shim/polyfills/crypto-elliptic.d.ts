// The part of `elliptic` the ECDH class stands on; the package ships no types.

declare module 'elliptic' {
  /** The package's big number (bn.js), which comes out of a curve and goes back in. */
  export interface BigNumber {
    toString: (base?: number) => string
    toArray: (endian?: 'be' | 'le', length?: number) => number[]
  }

  export interface BigNumberConstructor { new (value: string, base: number): BigNumber }

  export interface Point {
    isInfinity: () => boolean
    mul: (scalar: BigNumber) => Point
    eq: (other: Point) => boolean
    getX: () => BigNumber
    /** The point's bytes, whole (`04 || x || y`) or compressed (`02` or `03`, then `x`). */
    encode: (encoding: 'array', compact?: boolean) => number[]
  }

  export interface Curve {
    p: BigNumber
    point: (x: number[] | null, y: number[] | null) => Point
    decodePoint: (bytes: number[]) => Point
    validate: (point: Point) => boolean
  }

  export class ec {
    constructor (curve: string)
    curve: Curve
    /** The order of the base point. */
    n: BigNumber
    /** The base point. */
    g: Point
  }

  const elliptic: { ec: typeof ec }
  export default elliptic
}
