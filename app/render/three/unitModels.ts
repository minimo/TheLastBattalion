import * as THREE from 'three'
import { FACTION } from './models'
import { createUnitAssetModel as asset, type UnitAsset } from './unitAsset'
import bannerAsset from './assets/banner.json'
import monsterBannerAsset from './assets/monsterBanner.json'
import arrowAsset from './assets/arrow.json'

export type PartRole = 'body' | 'legL' | 'legR' | 'weapon' | 'carry' | 'nock' | 'mountFront' | 'mountBack'

export interface UnitPart {
    role: PartRole
    pivot: THREE.Vector3
    geometry: THREE.BufferGeometry
    /** 影を落とさない遠景の兵士に使う簡略形状。無い部位は遠景では描かない。 */
    farGeometry?: THREE.BufferGeometry
}

export interface UnitModel {
    parts: UnitPart[]
    /** 描画時の縮尺。 */
    scale: number
}

const propGeometry = (data: UnitAsset, name: string) => asset(data, name, FACTION.player).parts[0]!.geometry

/** 隊長が背負う幟（兵と同じ縮尺のモデル座標、原点は竿の根元）。遠目でも部隊の要とわかるよう兵の倍ほどの高さにする。 */
export function createBannerGeometry() {
    return propGeometry(bannerAsset, 'banner')
}

/** モンスター軍の隊長が背負う幟（原点は竿の根元）。十字の槍に、下端の裂けた赤い布と紋章を吊るす。 */
export function createMonsterBannerGeometry() {
    return propGeometry(monsterBannerAsset, 'monster-banner')
}

/** 飛んでいる矢（+Z が矢じり）。遠目でも見えるよう実寸より太く明るくする。 */
export function createArrowGeometry() {
    return propGeometry(arrowAsset, 'arrow')
}

/** 矢の後ろに伸びる軌跡（+Z の端が矢の位置）。 */
export function createArrowTrailGeometry() {
    const geometry = new THREE.BoxGeometry(.12, .12, 1)
    geometry.translate(0, 0, -.5)
    return geometry
}
