import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { SLUG } from '../auth/api-key.util.js';
import { Project } from '../database/entities/index.js';

@Injectable()
export class ProjectsService {
  constructor(@InjectRepository(Project) private readonly projects: Repository<Project>) {}

  async create(id: string, name?: string): Promise<Project> {
    if (!SLUG.test(id)) throw new Error(`project id must be 2-64 lowercase letters, digits, - or _ (got "${id}")`);
    const res = await this.projects.createQueryBuilder().insert().values({ id, name: name?.trim() || id }).orIgnore().returning('*').execute();
    if (!res.raw?.length) throw new Error(`project "${id}" already exists`);
    return this.projects.findOneByOrFail({ id });
  }

  list(): Promise<Project[]> {
    return this.projects.find({ order: { createdAt: 'ASC' } });
  }

  async mustExist(id: string): Promise<void> {
    if (!(await this.projects.existsBy({ id }))) throw new Error(`no project "${id}" (create it with: project create ${id})`);
  }
}
