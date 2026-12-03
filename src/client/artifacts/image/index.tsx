import { Plate } from '../../components/Plate';
import { SaveForm } from '../../components/SaveForm';
import type { ArtifactRenderer } from '../types';

/**
 * One credited image on the table. The picture takes the width; credit, source,
 * time and status sit under it. "Change the search" lives with the spread this
 * image arrived in (see encounter/Spread.tsx), because it applies to the call,
 * not to one picture.
 */
const ImageArtifact: ArtifactRenderer<'image'> = ({ artifact, stored }) => {
  const { image, embed, maker, objectDate, link } = artifact.payload;
  return (
    <Plate
      title={artifact.title}
      image={image}
      embed={embed}
      maker={maker}
      date={objectDate}
      credit={artifact.provenance.rights.credit}
      source={artifact.provenance.source}
      link={link}
      provenance={artifact.provenance}
    >
      <SaveForm artifactIds={[stored.artifact.id]} defaultTitle={artifact.title} label="Save as exhibit" />
    </Plate>
  );
};

export default ImageArtifact;
