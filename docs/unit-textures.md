# 兵士と装備の制作・書き出し

[全14種の形状と動き](troop-runtime.md)　｜　[最終検証](unit-final-review.md)　｜　[描画仕様](army-rendering.md)

## 現在の描画に反映する手順

どのモデルもゲームでは5段階のLODを使う。兵士の影と表示精度は独立しており、影が消えても旧モデルには切り替わらない。以下のコマンドはプロジェクト直下で実行する。Blenderのコマンド名は環境に合わせて読み替える。

### 人間軍の重装剣盾兵

接写の造形と動作を変えるときは [guard-motion.glb](../assets/blender/guard/guard-motion.glb) を更新する。[原型の生成](../scripts/blender/guard.py) は guard.blend と guard.glb、[動作の生成](../scripts/blender/guard_motion.py) は guard-motion.blend と guard-motion.glb を上書きする。手で調整した原型がある場合はそのファイルを残し、必要な工程から実行する。

```sh
Blender --background --factory-startup --python-exit-code 1 --python scripts/blender/guard.py
Blender --background --factory-startup --python-exit-code 1 --python scripts/blender/guard_motion.py
node scripts/bake-guard.mjs
```

LOD 2〜4を調整するときは [guard-lod.mjs](../scripts/guard-lod.mjs) を編集し、最後のコマンドだけ実行する。既存のGLBを読み、接写用の public/assets/units/guard/ と、姿勢・配色・中遠景を含む [guardCore.json](../app/render/three/assets/guardCore.json) を更新する。盾の輪郭、紋章、配色、装備と手の位置を全段階で確認する。パレットの変更時は原型と中遠景のタイル順も揃える。

### ほかの13種と乗騎

[体格・関節](../app/render/three/troopRig.ts)、[装備・材質](../app/render/three/troopMesh.ts)、[人間の顔](../app/render/three/humanHead.ts)、[魔王軍の顔](../app/render/three/demonHead.ts)、[乗騎](../app/render/three/mountMesh.ts)、[動作](../app/render/three/troopMotion.ts) を編集する。形状は実行時に共有メッシュとして生成される。Blenderの再書き出しは不要。布と毛の指定は個体差の適用範囲にもなる。盾の地色・紋章と陣営色の布を区別し、すべてのLODに同じ材質の指定を使う。

### 共通テクスチャ・幟・矢

`unit-albedo.png` は幟・矢と13種のLOD 0〜1が使う共通の質感画像。`unit-mask.png` は幟・矢に使う。13種は全距離で粗さと金属度を頂点に保持し、LOD 2以降では質感画像のサンプリングを省く。両軍の幟と矢を編集する場合は assets/blender/units.blend の該当シーンを使う。

```sh
Blender --background --factory-startup --python-exit-code 1 --python scripts/blender/generate-unit-atlas.py
Blender --background --factory-startup --python-exit-code 1 --python scripts/blender/export-all.py -- --props-only
```

2行目は banner.json、monsterBanner.json、arrow.json だけを書き出す。`--props-only` を外すと比較用の旧兵士JSONも上書きする。

### 確認

```sh
npm test -- app/render/ tests/render/
SCREENSHOTS=/tmp/tlb-units node scripts/preview-units.mjs
SCREENSHOTS=/tmp/tlb-field node scripts/check-troop-field.mjs
```

画像の生成にはChromeとPlaywrightが必要。最後のコマンドでは別のターミナルで `npm run dev` を起動して8100番を使う。固定照明の比較と、昼夜・3画質の実戦画面の両方で確認する。

---

## 旧兵士モデルの制作記録

以下の兵士の面数、手順、距離判定は移行前の記録。現行のゲームで読み込む旧形式のJSONは幟2種と矢だけ。

- `public/assets/units/unit-albedo.png`：1024px。色のない質感（鋼・鎖帷子・革・布・木など）を4×4のセルに並べる。
- `public/assets/units/unit-mask.png`：512px。同じ配置で G が粗さ、B が金属度。

色は今までどおり頂点カラーが持ち、テクスチャを掛け合わせる。陣営色も頂点カラーなので、陣営別のテクスチャは要らない。テクスチャのセルは平均の明るさを揃えているため、縮小時に隣のセルと混ざっても色は変わらない。

目の光や矢のように質感の要らない面は白いセルを参照し、頂点カラーだけで描かれる。

### 移行状況

全12兵種と幟・矢が移行済み。幟は人間156→78前後、魔王軍240→約100、矢60→17前後の三角形に減らした。正確な数は書き出し時に表示される。

| 兵種 | 人間 | 三角形数（置き換え前） | 魔王軍 | 三角形数（置き換え前） |
|---|---|---:|---|---:|
| 歩兵 | 剣盾兵 | 608（708） | オーク | 612（624） |
| 槍兵 | 大盾の槍兵 | 654（684） | オーク | 596（612） |
| 弓兵 | 弓兵 | 536（624） | ゴブリン | 530（588） |
| 騎兵 | 騎馬槍兵 | 744（744） | オオカミ騎兵 | 777（804） |
| 補給兵 | 荷を背負う補給兵 | 546（660） | ゴブリン | 558（600） |
| 工兵 | 丸太と大槌 | 563（660） | オーク | 583（588） |

弓兵の三角形数は画面に出る分。通常時の腕と弓（106三角形）と構えた腕・弓・矢（151三角形）のうち、大きい方で計算する。

### 近景モデルの仕上げ

[両軍12モデルの正面比較](../assets/blender/unit-phase5.png)。左から歩兵・槍兵・弓兵・補給兵・工兵・騎兵。

- 書き出し時に `unit_detail.py` で脚の太さ、胸甲の稜線と首当て、顔周り、馬具、オオカミの襟毛、剣・槍の断面を整える。靴と鞍を組み直して面数を確保した。身長と各関節の支点は従来どおり。
- 仕上げは各スタディの座標に合わせて行う。編集用の `.blend` には保存しない。元の靴や鞍の位置、武器の軸などを変更した場合は仕上げ処理も合わせ、書き出したJSONをプレビューする。
- `node scripts/preview-units.mjs` で正面・側面・背面・遠景を撮影できる。プロジェクトのルートで実行し、Playwright と Chrome を使用する。出力先は `SCREENSHOTS` で指定し、既定では `/tmp/tlb-units` に保存する。ゲームと同じ形状と材質を固定照明で確認する。

### 遠景モデル

影を落とさない遠景の兵士（距離がおよそ850を超えるか、高さが数pxの兵士）には、106〜120三角形（騎兵は180）の簡略モデルを使う。`army.ts` の影なしバッチが `farGeometry` を描くので、描画回数は増えない。

- `unit_distance.py` で頭・胴・脚・武器を兵種に合わせた立体で組み、同じJSONの `lod` に入れる。編集用の `.blend` は変更しない。
- 陰影は遠景モデルごとに焼き込む。UVは各材質のセル中央に集め、隣り合う面で頂点を共有する。
- 遠景の弓兵は携えた姿勢だけで、構えの部位（`weapon`、`nock`）を持たない。遠景では攻撃中も弓を構えて見えない。

### ファイル

- `scripts/blender/unit_surfaces.py`：セルの配置、粗さ・金属度、共通パレット。色の調整はここで行う。
- `scripts/blender/generate-unit-atlas.py`：テクスチャ2枚を生成する。同じ入力からは同じ画像ができる。
- `scripts/blender/export-all.py`：全モデルをまとめて再書き出しする。近景と遠景それぞれの三角形の上限もここに書く。
- `scripts/blender/export-unit.py`：全兵種共通の書き出し。UV、角度で滑らかさを分けた法線、頂点に焼き込む陰影をメッシュから自動で作る。
- `scripts/blender/unit_kit.py`：モデル生成の共通部品。
- `scripts/blender/refine-units.py`：オーク・ゴブリン・オオカミ騎兵・人間の補給兵と工兵の生成。兵種ごとにシーンを追加し、開いているファイルは保存しない。編集用データは `assets/blender/units.blend`。
- `app/render/three/unitAsset.ts`：書き出したJSONの読み込み。`app/render/three/unitMaterial.ts`：共有マテリアル。
- `assets/blender/unit-pilot-close.png`、`unit-pilot-squads.png`、`unit-humans.png`、`unit-monsters.png`、`unit-archer-poses.png`、`unit-monster-banner.png`：ゲームと同じライトと描画コードで撮った確認画像（地面は単色で、実際の地形ではない）。

### 反映の手順

旧版の再生成に使ったコマンド

```sh
Blender --background --python scripts/blender/generate-unit-atlas.py
```

旧モデルを含む全JSONの再書き出し（`.blend` は保存されない）

```sh
Blender --background --factory-startup --python scripts/blender/export-all.py
```

起動中のBlenderからは、`EXPORT_ARGV` に `export-unit.py` の引数のリストを渡して `exec` する。
