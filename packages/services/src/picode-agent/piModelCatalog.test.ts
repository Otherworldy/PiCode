import { expect, it } from "vitest";
import { createPiModelCatalogCoordinator, type PiModelCatalogSnapshot } from "./piModelCatalog.js";

it("guards against out-of-order presentation reads and stale catalog pushes", () => {
  const published: PiModelCatalogSnapshot[] = [];
  const coordinator = createPiModelCatalogCoordinator((catalog) => {
    published.push(catalog);
    return null;
  });

  const clientA = {};
  const clientB = {};
  const staleModel = { providerId: "builtin", modelId: "base" };
  const extModel = { providerId: "antigravity", modelId: "gemini-4-neon" };

  const slowEpoch = coordinator.beginPresentationRead("/ws");
  expect(coordinator.acceptCatalogPush("/ws", clientA, 1, { models: [staleModel, extModel] })).toBe(
    true,
  );
  // 同一 client 上重复或回退的 catalogSeq 被丢弃
  expect(coordinator.acceptCatalogPush("/ws", clientA, 1, { models: [staleModel] })).toBe(false);
  // 较早发出的 readWorkspacePresentation 晚于推送返回，不能覆盖已推送的扩展目录
  expect(coordinator.commitPresentationRead("/ws", slowEpoch, { models: [staleModel] })).toBe(
    false,
  );

  // 后发出的 readWorkspacePresentation 若无更新，可以正常提交
  const freshEpoch = coordinator.beginPresentationRead("/ws");
  expect(
    coordinator.commitPresentationRead("/ws", freshEpoch, { models: [staleModel, extModel] }),
  ).toBe(true);

  // 新启动的 agent client（clientB）seq 重新从 1 开始仍被接受
  expect(coordinator.acceptCatalogPush("/ws", clientB, 1, { models: [staleModel] })).toBe(true);
  expect(published).toHaveLength(3);
});
