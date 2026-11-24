const [, , , instanceId, channel] = location.pathname.split("/");
const send = (type) =>
  parent.postMessage(
    {
      protocol: "picode-native-plugin-page",
      version: 1,
      channel,
      instanceId,
      type,
    },
    "*",
  );
let isolated = false;
try {
  void parent.document;
} catch {
  isolated = window.origin === "null";
}
document.querySelector("#result").textContent = isolated
  ? "Settings page isolated"
  : "Isolation failed";
document.querySelector("#close").addEventListener("click", () => send("close"));
send("ready");
