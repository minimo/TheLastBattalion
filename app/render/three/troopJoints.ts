import * as T from 'three'

type P = T.Vector3
// Synchronous scratch only. Results always belong to the caller, so solving
// the next limb cannot overwrite a matrix or joint from the previous one.
const bindDir = new T.Vector3(),
    solvedDir = new T.Vector3(),
    axis = new T.Vector3()
const scale = new T.Matrix4(),
    rotation = new T.Quaternion()

// Rotate a bind segment onto the solved segment, scaling only along its axis.
export function segment(a: P, b: P, start: P, end: P, out = new T.Matrix4()) {
    bindDir.subVectors(b, a)
    solvedDir.subVectors(end, start)
    const stretch = solvedDir.length() / bindDir.length() - 1
    bindDir.normalize()
    const { x, y, z } = bindDir
    scale.set(
        1 + x * x * stretch,
        x * y * stretch,
        x * z * stretch,
        0,
        y * x * stretch,
        1 + y * y * stretch,
        y * z * stretch,
        0,
        z * x * stretch,
        z * y * stretch,
        1 + z * z * stretch,
        0,
        0,
        0,
        0,
        1,
    )
    rotation.setFromUnitVectors(bindDir, solvedDir.normalize())
    out.makeRotationFromQuaternion(rotation).multiply(scale)
    // Map the bind origin a onto start without two translation products.
    const m = out.elements
    m[12] = -a.x * m[0] - a.y * m[4] - a.z * m[8] + start.x
    m[13] = -a.x * m[1] - a.y * m[5] - a.z * m[9] + start.y
    m[14] = -a.x * m[2] - a.y * m[6] - a.z * m[10] + start.z
    return out
}
// Solve the knee/elbow in the plane through the bend direction. The segment
// matrices still meet at the joint if a target is just beyond full extension.
export function bend(a: P, joint: P, b: P, start: P, end: P, pole: P, out = new T.Vector3()) {
    axis.subVectors(end, start)
    const d = axis.length()
    axis.normalize()
    const upper = a.distanceToSquared(joint),
        lower = b.distanceToSquared(joint)
    if (d < 1e-8) {
        if (pole.lengthSq() < 1e-12) pole.set(0, 0, 1)
        return out.copy(start).addScaledVector(pole.normalize(), Math.sqrt(upper))
    }
    const along = (upper - lower + d * d) / (2 * d)
    pole.addScaledVector(axis, -pole.dot(axis))
    if (pole.lengthSq() < 1e-12) {
        // A collinear pole otherwise collapses the elbow onto the shoulder axis.
        if (Math.abs(axis.x) < 0.9) pole.set(1, 0, 0)
        else pole.set(0, 0, 1)
        pole.addScaledVector(axis, -pole.dot(axis))
    }
    pole.normalize()
    return out
        .copy(start)
        .addScaledVector(axis, along)
        .addScaledVector(pole, Math.sqrt(Math.max(0, upper - along * along)))
}
