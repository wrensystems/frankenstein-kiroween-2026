import { z } from 'zod';
import { CapabilityName, Connection, OrganDescription, type Organ } from '../shared/contracts';

/**
 * Organ registry. Organs are discovered from `src/server/organs/<name>/index.ts`
 * (default export: an Organ). Vite resolves the glob at build time, so discovery
 * works the same in dev (ssrLoadModule), tests (vitest) and the built server.
 * Adding an organ never edits this file.
 */
const discovered = import.meta.glob<{ default: Organ<any, any> }>('./organs/*/index.ts', { eager: true });

export class Registry {
  private readonly organs = new Map<string, Organ<any, any>>();

  constructor(organs: Organ<any, any>[]) {
    for (const organ of organs) {
      CapabilityName.parse(organ.name);
      if (this.organs.has(organ.name)) throw new Error(`Duplicate organ capability ${organ.name}`);
      if (!(organ.timeoutMs > 0)) throw new Error(`Organ ${organ.name} needs a positive timeoutMs`);
      this.organs.set(organ.name, organ);
    }
  }

  get(name: string): Organ<any, any> | undefined {
    return this.organs.get(name);
  }

  names(): string[] {
    return [...this.organs.keys()].sort();
  }

  async describe(): Promise<OrganDescription[]> {
    const out: OrganDescription[] = [];
    for (const name of this.names()) {
      const o = this.organs.get(name)!;
      out.push(
        OrganDescription.parse({
          name: o.name,
          title: o.title,
          description: o.description,
          effect: o.effect,
          argsSchema: z.toJSONSchema(o.args, { unrepresentable: 'any', io: 'input' }),
          resultSchema: z.toJSONSchema(o.result, { unrepresentable: 'any' }),
          connection: Connection.parse(await o.connection()),
          allowedTargets: o.allowedTargets,
          requiredGrants: o.requiredGrants,
          dataClasses: o.dataClasses,
          timeoutMs: o.timeoutMs,
          artifactKinds: o.artifactKinds,
        }),
      );
    }
    return out;
  }
}

/** Registry of every organ folder found under src/server/organs. */
export function discoverOrgans(): Registry {
  const organs = Object.entries(discovered).map(([path, mod]) => {
    if (!mod.default || typeof mod.default.run !== 'function') {
      throw new Error(`${path} must default-export an Organ (see src/shared/contracts.ts)`);
    }
    return mod.default;
  });
  return new Registry(organs);
}
