import { Provenance } from '../../components/Provenance';
import { EffectStatusLine, SimulatedBanner } from '../../connectors/Labels';
import type { ArtifactRenderer } from '../types';

/** A task, its destination, and where writing it stands. The link only shows for a real task. */
const TaskArtifact: ArtifactRenderer<'task'> = ({ artifact }) => {
  const { content, due, project, status, externalId, link } = artifact.payload;
  return (
    <article className="artifact artifact-task" data-execution={artifact.provenance.execution}>
      <SimulatedBanner provenance={artifact.provenance} />
      <h3>{content}</h3>
      <EffectStatusLine status={status} service="Todoist" />
      <dl>
        {project ? (
          <>
            <dt>Project</dt>
            <dd>{project}</dd>
          </>
        ) : null}
        {due?.date || due?.datetime ? (
          <>
            <dt>Due</dt>
            <dd>{due.datetime ?? due.date}</dd>
          </>
        ) : null}
        {externalId && externalId !== 'unconfirmed' ? (
          <>
            <dt>Todoist task ID</dt>
            <dd>{externalId}</dd>
          </>
        ) : null}
      </dl>
      {link ? (
        <p>
          <a href={link} target="_blank" rel="noreferrer">
            Open in Todoist
          </a>
        </p>
      ) : null}
      <Provenance provenance={artifact.provenance} />
    </article>
  );
};

export default TaskArtifact;
