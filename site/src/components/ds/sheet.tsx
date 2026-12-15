import { count } from "@/lib/format";
import { featured, ranked } from "@/lib/campaigns";
import { sheetTracks } from "@/lib/tracks";

/**
 * The answer sheet: one real task per track with the key its answer is checked against. Each key is written one
 * character to a box, the way a marking form takes an answer. The row's timing mark and the last column lead to the
 * chart the track resolves into.
 */

export function Boxes({ text }: { text: string }) {
  return (
    <span className="boxes">
      {text.split(", ").map((word) => (
        <span key={word} className="boxes-word" role="img" aria-label={word}>
          {[...word].map((c, i) => (
            <span key={`${i}${c}`} className="box">
              {c}
            </span>
          ))}
        </span>
      ))}
    </span>
  );
}

export function AnswerSheet() {
  return (
    <table className="sheet">
      <caption className="sr-only">One frozen task from each track, with the key a script checks the answer against.</caption>
      <thead>
        <tr>
          <th scope="col">Track</th>
          <th scope="col">Task</th>
          <th scope="col">Key</th>
          <th scope="col">Result in {featured.name}</th>
        </tr>
      </thead>
      <tbody>
        {sheetTracks.map((t) => {
          const run = featured.tracks.find((x) => x.id === t.id);
          return (
            <tr key={t.id}>
              <th scope="row">{t.name}</th>
              <td className="sheet-task">
                <span className="sheet-question">{t.sample.question}</span>
                <a href={`/${t.id}#task`} className="sheet-id">
                  {t.sample.taskId}
                </a>{" "}
                <span className="sheet-set">from the {t.sample.set}</span>
              </td>
              <td className="sheet-key">
                <Boxes text={t.sample.keyText} />
              </td>
              <td className="sheet-result">{run ? <a href={`#${t.id}`}>{count(ranked(run).length, "provider")} ranked</a> : <a href={`/${t.id}`}>Other campaigns</a>}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
