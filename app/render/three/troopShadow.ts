import * as THREE from 'three'
import type { GuardRange } from './guardModel'

// Colour seams split vertices by normal, UV or paint. The depth shader only
// reads position and joint data, including both weights on the HD guard.
export function shadowIndex(source: THREE.BufferGeometry, range: GuardRange, sharedWithBody: boolean) {
    const original = source.index!
    const position = source.getAttribute('position')
    const joints = source.getAttribute('guardJoints')
    const first = new Map<string, number>()
    const ids = original.array.slice(range.start, range.start + range.count)
    let changed = false
    for (let k = 0; k < ids.length; k++) {
        const i = ids[k]!
        const joint =
            joints.itemSize === 1 ? joints.getX(i) : joints.getX(i) | (joints.getY(i) << 8) | (joints.getZ(i) << 16)
        const key = `${position.getX(i)},${position.getY(i)},${position.getZ(i)},${joint}`
        const id = first.get(key)
        if (id === undefined) first.set(key, i)
        else if (id !== i) {
            ids[k] = id
            changed = true
        }
    }
    if (!changed) return { index: original, range }
    // Dedicated shadow tails can be rewritten before the first upload.
    // If LOD 4 also draws colour, keep its original triangles intact.
    if (!sharedWithBody) {
        original.array.set(ids, range.start)
        return { index: original, range }
    }
    const data =
        original.array instanceof Uint32Array
            ? new Uint32Array(original.count + ids.length)
            : new Uint16Array(original.count + ids.length)
    data.set(original.array)
    data.set(ids, original.count)
    return { index: new THREE.BufferAttribute(data, 1), range: { start: original.count, count: ids.length } }
}
