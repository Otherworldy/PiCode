import {
  defaultRehypePlugins,
  defaultRemarkPlugins,
  Streamdown,
  type Components,
} from "streamdown";

// 问卷可以由任何插件提供。使用聊天已有的解析器，不安装 HTML 解析器、图片、链接或代码工具栏。
const elements = [
  "p",
  "strong",
  "em",
  "del",
  "ul",
  "ol",
  "li",
  "br",
  "blockquote",
  "pre",
  "code",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
] as const;
const components: Components = Object.fromEntries(elements.map((tag) => [tag, tag]));
const rehype = [defaultRehypePlugins.sanitize!, defaultRehypePlugins.harden!];
const remark = [defaultRemarkPlugins.gfm!];
const layout =
  "min-w-0 max-w-full space-y-1 break-words text-ui-base [&_ul]:list-disc [&_ol]:list-decimal [&_ul]:pl-5 [&_ol]:pl-5 [&_pre]:overflow-x-auto [&_pre]:whitespace-pre [&_pre]:rounded-md [&_pre]:bg-hover [&_pre]:p-2 [&_code]:font-mono [&_code]:text-ui-sm [&_table]:block [&_table]:max-w-full [&_table]:overflow-x-auto [&_td]:border [&_td]:border-border [&_td]:px-2 [&_th]:border [&_th]:border-border [&_th]:px-2";
export function QuestionMarkdown({ children }: { children: string }) {
  return (
    <Streamdown
      mode="static"
      parseIncompleteMarkdown={false}
      controls={false}
      skipHtml
      allowedElements={elements}
      unwrapDisallowed
      components={components}
      rehypePlugins={rehype}
      remarkPlugins={remark}
      className={layout}
    >
      {children}
    </Streamdown>
  );
}
