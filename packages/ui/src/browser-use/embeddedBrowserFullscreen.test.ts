import { describe, expect, it, vi } from "vitest";
import {
  EmbeddedBrowserFullscreenChannels,
  type EmbeddedBrowserFullscreenCommand,
} from "@picode/shared";
import { bindEmbeddedBrowserFullscreen } from "./embeddedBrowserFullscreen.js";

function fixture() {
  const events = new EventTarget();
  const send = vi.fn<
    (_channel: string, _command: EmbeddedBrowserFullscreenCommand) => Promise<void>
  >(async () => {});
  const projected = vi.fn<(active: boolean) => void>();
  const webview = Object.assign(events, { send }) as unknown as ElectronWebviewTag;
  const binding = bindEmbeddedBrowserFullscreen(webview, projected);
  const dispatch = (type: string, extra?: object) =>
    events.dispatchEvent(Object.assign(new Event(type), extra));
  const command = () => send.mock.lastCall?.[1];
  const ack = (generation: number | undefined, documentId: string, active: boolean) =>
    dispatch("ipc-message", {
      channel: EmbeddedBrowserFullscreenChannels.State,
      args: [{ generation, documentId, active }],
    });
  return { binding, send, projected, dispatch, command, ack };
}

describe("embedded browser fullscreen binding", () => {
  it("waits for a document and binds only the active surface", () => {
    const { binding, dispatch, send, command, ack, projected } = fixture();
    binding.setEligible(true);
    expect(send).not.toHaveBeenCalled();
    dispatch("dom-ready");
    expect(command()).toMatchObject({ kind: "bind", eligible: true });
    const generation = command()?.generation;
    ack(generation, "current", true);
    expect(projected).not.toHaveBeenLastCalledWith(true);
    ack(generation, "current", false);
    ack(generation, "other", true);
    expect(projected).not.toHaveBeenLastCalledWith(true);
    ack(generation, "current", true);
    expect(projected).toHaveBeenLastCalledWith(true);
    binding.exit();
    expect(command()).toEqual({ kind: "exit", generation, documentId: "current" });
  });

  it("revokes hidden pages and accepts new requests from the same document on return", () => {
    const { binding, dispatch, command, ack, projected } = fixture();
    binding.setEligible(true);
    dispatch("dom-ready");
    const firstGeneration = command()?.generation;
    ack(firstGeneration, "document", false);
    ack(firstGeneration, "document", true);
    binding.setEligible(false);
    expect(command()).toMatchObject({ kind: "bind", eligible: false });
    ack(firstGeneration, "document", true);
    expect(projected).toHaveBeenLastCalledWith(false);
    binding.setEligible(true);
    const nextGeneration = command()?.generation;
    expect(nextGeneration).not.toBe(firstGeneration);
    ack(nextGeneration, "document", false);
    ack(nextGeneration, "document", true);
    expect(projected).toHaveBeenLastCalledWith(true);
  });

  it("rebinds a surviving document after loading stops without another dom-ready", () => {
    const { binding, dispatch, send, command, ack, projected } = fixture();
    binding.setEligible(true);
    dispatch("did-stop-loading");
    expect(send).not.toHaveBeenCalled();
    dispatch("dom-ready");
    const firstGeneration = command()?.generation;
    dispatch("did-start-navigation", { isMainFrame: true, isInPlace: false });
    dispatch("did-stop-loading");
    expect(command()).toMatchObject({ kind: "bind", eligible: true });
    const recovered = command()?.generation;
    expect(recovered).not.toBe(firstGeneration);
    ack(recovered, "cached", false);
    ack(recovered, "cached", true);
    expect(projected).toHaveBeenLastCalledWith(true);
    dispatch("render-process-gone");
    dispatch("did-stop-loading");
    expect(command()).toMatchObject({ kind: "bind", eligible: false });
  });

  it("isolates late acknowledgements from a disposed guest and another window", () => {
    const previous = fixture();
    const replacement = fixture();
    const otherWindow = fixture();
    for (const view of [previous, replacement, otherWindow]) {
      view.binding.setEligible(true);
      view.dispatch("dom-ready");
      view.ack(view.command()?.generation, "same-document-label", false);
    }
    const previousGeneration = previous.command()?.generation;
    previous.binding.dispose();
    replacement.ack(previousGeneration, "same-document-label", true);
    replacement.ack(otherWindow.command()?.generation, "same-document-label", true);
    expect(replacement.projected).toHaveBeenLastCalledWith(false);
    replacement.ack(replacement.command()?.generation, "same-document-label", true);
    expect(replacement.projected).toHaveBeenLastCalledWith(true);
    expect(otherWindow.projected).toHaveBeenLastCalledWith(false);
  });

  it("ignores in-page and subframe navigation and discards replaced documents and webviews", () => {
    const { binding, dispatch, send, command, ack, projected } = fixture();
    binding.setEligible(true);
    dispatch("dom-ready");
    const firstGeneration = command()?.generation;
    ack(firstGeneration, "old", false);
    ack(firstGeneration, "old", true);
    dispatch("did-start-navigation", { isMainFrame: false, isInPlace: false });
    dispatch("did-start-navigation", { isMainFrame: true, isInPlace: true });
    expect(send).toHaveBeenCalledTimes(1);
    dispatch("did-start-navigation", { isMainFrame: true, isInPlace: false });
    expect(command()).toMatchObject({ kind: "bind", eligible: false });
    expect(projected).toHaveBeenLastCalledWith(false);
    dispatch("dom-ready");
    ack(firstGeneration, "old", true);
    expect(projected).toHaveBeenLastCalledWith(false);
    const nextGeneration = command()?.generation;
    ack(nextGeneration, "new", false);
    binding.dispose();
    ack(nextGeneration, "new", true);
    expect(projected).toHaveBeenLastCalledWith(false);
  });
});
