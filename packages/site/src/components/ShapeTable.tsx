import { FLOW_SHAPES, LANGUAGE_SHAPES, type FlowShape, type LanguageShape } from "../lib/shapes.ts";
import ScrollBox from "./ScrollBox.tsx";

const REPOSITORY = "https://github.com/mark1russell7/coeval/blob/main/";

function Source({ row }: { readonly row: LanguageShape }) {
  if ("npm" in row.source) return <a href={`https://www.npmjs.com/package/${row.source.npm}`}>{row.source.npm}</a>;
  return <a href={`${REPOSITORY}${row.source.file}`}>{row.source.file.split("/").slice(1).join("/")}</a>;
}

/** The table of the languages. Each row names a language, its shape of data flow, what it shares and what it varies. */
export function LanguageTable() {
  return (
    <ScrollBox label="The languages and their shapes">
      <table>
        <thead>
          <tr>
            <th>Language</th>
            <th>Shape</th>
            <th>From the kernel</th>
            <th>Its own part</th>
            <th>Source</th>
          </tr>
        </thead>
        <tbody>
          {LANGUAGE_SHAPES.map((row) => (
            <tr key={row.title}>
              <td>{row.title}</td>
              <td>{FLOW_SHAPES[row.shape].title}</td>
              <td>{row.shares}</td>
              <td>{row.varies}</td>
              <td>
                <Source row={row} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </ScrollBox>
  );
}

/** The table of the shapes. Each row gives a small picture in text, and the meaning of the shape. */
export function ShapeTable() {
  return (
    <table>
      <thead>
        <tr>
          <th>Shape</th>
          <th>Data flow</th>
          <th>Meaning</th>
        </tr>
      </thead>
      <tbody>
        {(Object.keys(FLOW_SHAPES) as FlowShape[]).map((shape) => (
          <tr key={shape}>
            <td>{FLOW_SHAPES[shape].title}</td>
            <td>
              <code>{FLOW_SHAPES[shape].flow}</code>
            </td>
            <td>{FLOW_SHAPES[shape].meaning}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
