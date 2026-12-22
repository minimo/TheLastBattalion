// The low 11 bits of guardPose.y hold the second atlas row. A float32 can
// represent the row and 13 bits of appearance together without rounding.
const rowBits = 11
export const poseRows = 1 << rowBits

// Mix sequential IDs without touching the simulation's random stream.
// ID 1 is the neutral reference used by the model comparison sheets.
export function troopSeed(id: number) {
    let n = id - 1
    n = Math.imul(n ^ (n >>> 16), 0x7feb352d)
    n = Math.imul(n ^ (n >>> 15), 0x846ca68b)
    return n ^ (n >>> 16)
}

export function packPose(seed: number, row: number) {
    // Four 3-bit values centred on 3 (width, stature, cloth, coat), then wear.
    return ((seed & 8191) ^ 0x6db) * poseRows + row
}

export function gaitOffset(seed: number) {
    return (seed >>> 24) / 256
}

// Scale after posing, about the ground contact point. Rider, tack and mount
// share this transform, as do the depth and colour passes. Preserve stride length.
export const bodyVariation = /* glsl */ `
    int traits = int(guardPose.y) >> ${rowBits};
    vec3 buildScale = vec3(1.0 + (float(traits & 7) - 3.0) * 0.015,
                           1.0 + (float((traits >> 3) & 7) - 3.0) * 0.01, 1.0);
`

// Only the two textured levels carry scratch coordinates. Use rest space
// so a mark stays on its plate while the soldier turns, strikes or falls.
export const wearVarying = /* glsl */ `
#ifdef USE_MAP
    varying vec3 vWear;
#endif
`
export const colourVariation = /* glsl */ `
    #include <color_vertex>
    float cloth = float((traits >> 6) & 7) - 3.0;
    float coat = float((traits >> 9) & 7) - 3.0;
    vColor.rgb *= vec3(1.0 + 0.065 * cloth * guardSurface.z)
                + vec3(0.14, 0.12, 0.10) * coat * guardSurface.w;
    #ifdef USE_MAP
        vec2 p = position.xy + position.z * vec2(0.72, -0.33);
        vWear.xy = vec2(p.x + 0.55*p.y, p.y - 0.55*p.x) + vec2(cloth, coat) * 0.067;
        vWear.z = step(0.45, guardSurface.y) * float(traits >> 12);
    #endif
`

export const wearFragment = /* glsl */ `
    #include <color_fragment>
    #ifdef USE_MAP
        // Two short tapered cuts. Fade below pixel size to prevent shimmer.
        vec2 d = mod(vWear.xy, vec2(0.39, 0.46)) - vec2(0.195, 0.23);
        float pixel = max(fwidth(vWear.y), 0.0001);
        float cut = min(abs(d.y) + abs(d.x) * 0.05,
                        abs(d.y - 0.016 - 0.09*d.x) + abs(d.x + 0.014) * 0.09);
        float mark = (1.0 - smoothstep(0.001, 0.003 + pixel, cut)) * min(1.0, 0.003/pixel);
        diffuseColor.rgb *= 1.0 - vWear.z * 0.68 * mark;
    #endif
`
