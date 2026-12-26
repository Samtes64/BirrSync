import { Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryColumn } from 'typeorm';
import { Project } from './project.entity.js';

/** A project API key. Only its SHA-256 hash is stored; the key itself is shown once, when created. */
@Entity('api_keys')
@Index('idx_api_keys_project', ['projectId'])
export class ApiKey {
  /** The public part of the key (bsk_<id>_...): safe to log and list. */
  @PrimaryColumn({ type: 'varchar', length: 32 }) id: string;
  @Column({ name: 'project_id', type: 'varchar', length: 64 }) projectId: string;
  @ManyToOne(() => Project, { onDelete: 'CASCADE' }) @JoinColumn({ name: 'project_id' }) project?: Project;
  @Column({ type: 'varchar', length: 128 }) name: string;
  @Column({ name: 'key_hash', type: 'char', length: 64, select: false }) keyHash: string;
  @Column({ type: 'text', array: true }) scopes: string[];
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt: Date;
  @Column({ name: 'last_used_at', type: 'timestamptz', nullable: true }) lastUsedAt: Date | null;
  @Column({ name: 'expires_at', type: 'timestamptz', nullable: true }) expiresAt: Date | null;
  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true }) revokedAt: Date | null;
}
