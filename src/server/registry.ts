import { z } from 'zod';
import { CapabilityName, Connection, OrganDescription, type Organ } from '../shared/contracts';

/**
 * Organ registry. Organs are discovered from `src/server/organs/<name>/index.ts`
 * (default export: an Organ). Vite resolves the glob at build time, so discovery
 * works the same in dev (ssrLoadModule), tests (vitest) and the built server.
 * Adding an organ never edits this file.
 */
const discovered = import.meta.glob<{ default: Organ<any, any> | Organ<any, any>[] }>('./organs/*/index.ts', { eager: true });

export class Registry {
  private readonly organs = new Map<string, Organ<any, any>>();

  constructor(organs: Organ<any, any>[]) {
    for (const organ of organs) {
      CapabilityName.parse(organ.name);
      if (this.organs.has(organ.name)) throw new Error(`Duplicate organ capability ${organ.name}`);
      if (!(organ.timeoutMs > 0)) throw new Error(`Organ ${organ.name} needs a positive timeoutMs`);
      if ((organ.effect === 'write' || organ.effect === 'delegate') && (typeof organ.target !== 'function' || organ.allowedTargets.length === 0)) {
        throw new Error(`Organ ${organ.name} is a ${organ.effect}: it must declare target(args) and at least one allowedTargets entry`);
      }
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
  // A folder may export one organ or an array of organs (e.g. sky.moon and sky.events together).
  const organs = Object.entries(discovered).flatMap(([path, mod]) => {
    const list = Array.isArray(mod.default) ? mod.default : [mod.default];
    for (const o of list) {
      if (!o || typeof o.run !== 'function') throw new Error(`${path} must default-export an Organ or Organ[] (see src/shared/contracts.ts)`);
    }
    return list;
  });
  return new Registry(organs);
}
