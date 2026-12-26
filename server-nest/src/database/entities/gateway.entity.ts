import { Column, CreateDateColumn, Entity, JoinColumn, ManyToOne, PrimaryColumn } from 'typeorm';
import { Project } from './project.entity.js';

/** A phone running the BirrSync app. It signs every request with its own secret. */
@Entity('gateways')
export class Gateway {
  @PrimaryColumn({ type: 'varchar', length: 64 }) id: string;
  @Column({ type: 'varchar', length: 128 }) name: string;
  /** HMAC key shared with the phone (it must be readable to check signatures, so it is not hashed). */
  @Column({ name: 'secret_key', type: 'varchar', length: 128, select: false }) secretKey: string;
  @Column({ name: 'last_heartbeat', type: 'timestamptz', nullable: true }) lastHeartbeat: Date | null;
  @Column({ name: 'battery_level', type: 'int', nullable: true }) batteryLevel: number | null;
  @Column({ name: 'is_online', type: 'boolean', default: true }) isOnline: boolean;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt: Date;
  @Column({ name: 'project_id', type: 'varchar', length: 64 }) projectId: string;
  @ManyToOne(() => Project, { onDelete: 'CASCADE' }) @JoinColumn({ name: 'project_id' }) project?: Project;
}
