import { Column, CreateDateColumn, Entity, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { Project } from './project.entity.js';

/** An endpoint told about the project's payments. Deliveries are signed with its secret. */
@Entity('webhooks')
export class Webhook {
  @PrimaryGeneratedColumn() id: number;
  /** Kept for server-go compatibility; always the project id. */
  @Column({ name: 'app_id', type: 'varchar', length: 64 }) appId: string;
  @Column({ name: 'target_url', type: 'text' }) targetUrl: string;
  @Column({ name: 'secret_key', type: 'varchar', length: 128, select: false }) secretKey: string;
  @Column({ name: 'is_active', type: 'boolean', default: true }) isActive: boolean;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt: Date;
  @Column({ name: 'project_id', type: 'varchar', length: 64 }) projectId: string;
  @ManyToOne(() => Project, { onDelete: 'CASCADE' }) @JoinColumn({ name: 'project_id' }) project?: Project;
}
