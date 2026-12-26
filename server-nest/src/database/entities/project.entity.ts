import { Column, CreateDateColumn, Entity, PrimaryColumn } from 'typeorm';

/** One app that takes payments. Its phones, payments, webhooks and API keys belong to it. */
@Entity('projects')
export class Project {
  @PrimaryColumn({ type: 'varchar', length: 64 }) id: string;
  @Column({ type: 'varchar', length: 128 }) name: string;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt: Date;
}
