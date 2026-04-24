import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn } from 'typeorm';

@Entity('locations')
export class Location {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ unique: true })
  hcmLocationId: string;

  @Column()
  name: string;

  @CreateDateColumn()
  createdAt: Date;
}
