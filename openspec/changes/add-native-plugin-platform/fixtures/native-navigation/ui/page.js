const [, , , encodedInstanceId, channel] = location.pathname.split("/");
const instanceId = decodeURIComponent(encodedInstanceId);
const send = (type) =>
  parent.postMessage(
    { protocol: "picode-native-plugin-page", version: 1, channel, instanceId, type },
    "*",
  );

let count = 0;
const counter = document.querySelector("#count");
document.querySelector("#increment").addEventListener("click", () => {
  count += 1;
  counter.textContent = `Count: ${count}`;
});
document.querySelector("#close").addEventListener("click", () => send("close"));
document.querySelector("#status").textContent = "Page script loaded";
send("ready");
