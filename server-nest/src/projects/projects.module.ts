import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Project } from '../database/entities/index.js';
import { ProjectsService } from './projects.service.js';

@Module({ imports: [TypeOrmModule.forFeature([Project])], providers: [ProjectsService], exports: [ProjectsService] })
export class ProjectsModule {}
