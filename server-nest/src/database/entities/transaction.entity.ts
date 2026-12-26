import { Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { numeric } from '../numeric.transformer.js';
import { Gateway } from './gateway.entity.js';
import { Project } from './project.entity.js';

export type TransactionStatus = 'UNCLAIMED' | 'CLAIMED' | 'EXPIRED';
export type Provider = 'TELEBIRR' | 'CBE';

/** A payment the phone received, read from the Telebirr/CBE SMS. Claimed at most once. */
@Entity('transactions')
@Index('idx_transactions_project', ['projectId', 'status', 'createdAt'])
export class Transaction {
  @PrimaryGeneratedColumn() id: number;
  @Column({ name: 'project_id', type: 'varchar', length: 64 }) projectId: string;
  @ManyToOne(() => Project, { onDelete: 'CASCADE' }) @JoinColumn({ name: 'project_id' }) project?: Project;
  @Column({ name: 'gateway_id', type: 'varchar', length: 64, nullable: true }) gatewayId: string | null;
  @ManyToOne(() => Gateway, { onDelete: 'SET NULL' }) @JoinColumn({ name: 'gateway_id' }) gateway?: Gateway;
  @Column({ name: 'transaction_id', type: 'varchar', length: 64, unique: true }) transactionId: string;
  @Column({ type: 'varchar', length: 32 }) provider: string;
  @Column({ type: 'numeric', precision: 12, scale: 2, transformer: numeric }) amount: number;
  @Column({ name: 'masked_phone', type: 'varchar', length: 32, nullable: true }) maskedPhone: string | null;
  @Column({ name: 'phone_suffix', type: 'varchar', length: 8, nullable: true }) phoneSuffix: string | null;
  @Column({ name: 'sender_name', type: 'varchar', length: 128, nullable: true }) senderName: string | null;
  @Column({ name: 'raw_text', type: 'text' }) rawText: string;
  @Column({ type: 'varchar', length: 20, default: 'UNCLAIMED' }) status: TransactionStatus;
  /** The project that claimed it (from the API key, never from the request). */
  @Column({ name: 'claimed_by_app_id', type: 'varchar', length: 64, nullable: true }) claimedByAppId: string | null;
  @Column({ name: 'claimed_by_key_id', type: 'varchar', length: 32, nullable: true }) claimedByKeyId: string | null;
  /** The caller's reference (its order/payment id): a repeat verify with it returns the same claim. */
  @Column({ name: 'claimed_by_user_id', type: 'varchar', length: 64, nullable: true }) claimedByUserId: string | null;
  @Column({ name: 'claimed_at', type: 'timestamptz', nullable: true }) claimedAt: Date | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt: Date;
}
