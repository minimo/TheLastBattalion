import * as THREE from 'three'
import type { ModelKit } from './models'

/** 前面が +X を向く押し出し形状。断面の横方向は Z、棟や通路は X 方向。 */
function extrudeFront(outline: THREE.Shape, depth: number, tile: number) {
    const geometry = new THREE.ExtrudeGeometry(outline, { depth, bevelEnabled: false })
    geometry.translate(0, 0, -depth / 2).rotateY(Math.PI / 2)
    const p = geometry.getAttribute('position'), n = geometry.getAttribute('normal'), uv = geometry.getAttribute('uv')
    for (let i = 0; i < p.count; i++) {
        const face = Math.abs(n.getX(i)) > .9
        uv.setXY(i, (face ? p.getZ(i) : p.getX(i)) / tile, p.getY(i) / tile)
    }
    return geometry
}

/** 両側に裾を垂らし、棟から支柱の間で布が少したわむ天幕。 */
export function tentCanvas() {
    const shape = new THREE.Shape()
    shape.moveTo(-6, 0)
    shape.lineTo(-5.4, 1.2)
    shape.lineTo(-2.3, 5)
    shape.lineTo(0, 9)
    shape.lineTo(2.3, 5)
    shape.lineTo(5.4, 1.2)
    shape.lineTo(6, 0)
    shape.closePath()
    return extrudeFront(shape, 24, 24)
}

/** 門の開口を実際にくり抜く。左右の端でも既存の桁下（17）を保つ。 */
export function gateArch(width: number, tile: number) {
    const shape = new THREE.Shape()
    const half = width / 2
    shape.moveTo(-half, 43)
    shape.lineTo(-half, 17)
    for (let i = -8; i <= 8; i++) {
        const t = i / 8
        shape.lineTo((half - 5) * t, 17 + 10 * (1 - t * t))
    }
    shape.lineTo(half, 17)
    shape.lineTo(half, 43)
    shape.closePath()
    return extrudeFront(shape, 18, tile)
}

/** 正面から読める陣営色と菱形の紋。静的部材と一緒に結合する。 */
export function hangStandard(kit: ModelKit, group: THREE.Group, cloth: THREE.Material, x: number, y: number, z: number, width: number) {
    const { part, box } = kit
    const edge = kit.metal(0xd1b46a)
    part(group, box, cloth, x, y, z, .22, width * 1.35, width)
    for (const side of [-1, 1]) {
        part(group, box, edge, x + .14, y, z + side * width * .42, .1, width * 1.35, width * .045)
    }
    part(group, box, edge, x + .18, y, z, .15, width * .38, width * .38).rotation.x = Math.PI / 4
    part(group, box, cloth, x + .28, y, z, .1, width * .19, width * .19).rotation.x = Math.PI / 4
}
