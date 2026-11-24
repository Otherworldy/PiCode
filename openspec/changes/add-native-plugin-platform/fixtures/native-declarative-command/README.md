# 声明式命令验收夹具

使用 Python 标准库构建 ZIP。

```bash
python -m zipfile -c native-declarative-command-probe-1.0.0.zip .picode-plugin
```

执行命令前，将本目录 `plugin.json` 复制到临时目录的 `.picode-plugin/plugin.json`，并在该临时目录中运行。通过 PiCode 插件商店安装 ZIP，授予 `command`，在桌面和配对 Web 分别提交 `/picode-command-probe`。本地模拟模型应收到展开的正文。撤销 `command` 后，在原会话中提交同一命令，模拟模型应收到原始输入。验收只记录展开与否。
