/** 同時に破棄する資源だけを登録する。共有素材・共有形状は貸し出し先で登録しない。 */
export function createResources() {
    const items = new Set<{ dispose(): void }>()
    return {
        own<T extends { dispose(): void }>(item: T): T {
            items.add(item)
            return item
        },
        dispose() {
            items.forEach(item => item.dispose())
            items.clear()
        },
    }
}
export type Resources = ReturnType<typeof createResources>
