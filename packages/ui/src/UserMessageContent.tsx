import * as React from "react";
import { parseQuotedMessage } from "./quoteSelection.js";

export default function UserMessageContent({ text }: { text: string }): React.ReactElement {
  const segments = parseQuotedMessage(text);
  return (
    <span style={styles.root}>
      {segments.map((segment, index) =>
        segment.kind === "quote" ? (
          <blockquote key={index} data-quote-block="true" style={styles.quote}>
            <span style={styles.quoteText}>{segment.text}</span>
            <span style={styles.source}>{segment.source}</span>
          </blockquote>
        ) : (
          <span key={index} style={styles.text}>{segment.text}</span>
        ),
      )}
    </span>
  );
}

const styles: Record<string, React.CSSProperties> = {
  root: { display: "flex", flexDirection: "column", gap: 6, minWidth: 0 },
  quote: {
    display: "flex",
    flexDirection: "column",
    gap: 5,
    margin: 0,
    padding: "7px 9px",
    borderLeft: "3px solid rgba(26, 20, 15, 0.42)",
    borderRadius: "4px 8px 8px 4px",
    background: "rgba(0, 0, 0, 0.12)",
    color: "inherit",
    whiteSpace: "pre-wrap",
  },
  quoteText: { fontSize: 13, lineHeight: 1.5, overflowWrap: "anywhere" },
  source: { fontSize: 11, lineHeight: 1.4, color: "rgba(26, 20, 15, 0.68)" },
  text: { whiteSpace: "pre-wrap", overflowWrap: "anywhere" },
};
