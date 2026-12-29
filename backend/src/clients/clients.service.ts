import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { Role } from '../common/enums/role.enum';
import { AuthenticatedUser } from '../common/interfaces/authenticated-user.interface';
import { CreateClientDto, UpdateClientDto } from './dto/client.dto';
import { ClientsRepository } from './clients.repository';

@Injectable()
export class ClientsService {
  constructor(
    private readonly clientsRepository: ClientsRepository,
    private readonly auditService: AuditService,
  ) {}

  findAll(user: AuthenticatedUser) {
    return this.clientsRepository.findAll(
      [Role.ADMIN, Role.CAIXA].includes(user.role)
        ? {}
        : { createdById: user.sub },
    );
  }

  async findOne(id: string, user: AuthenticatedUser) {
    const client = await this.clientsRepository.findById(id);
    this.ensureOwnership(client, user);
    return client;
  }

  async create(dto: CreateClientDto, user: AuthenticatedUser) {
    if (dto.creditLimit && user.role !== Role.ADMIN)
      throw new ForbiddenException(
        'Apenas administradores podem conceder crédito',
      );
    const client = await this.clientsRepository.create({
      ...dto,
      createdById: user.sub,
    });

    await this.auditService.logAction({
      actorId: user.sub,
      action: 'clients.create',
      entityType: 'client',
      entityId: client.id,
    });
    return client;
  }

  async update(id: string, dto: UpdateClientDto, user: AuthenticatedUser) {
    if (dto.creditLimit !== undefined && user.role !== Role.ADMIN)
      throw new ForbiddenException(
        'Apenas administradores podem alterar o limite',
      );
    await this.findOne(id, user);
    const client = await this.clientsRepository.update(id, { ...dto });
    await this.auditService.logAction({
      actorId: user.sub,
      action: 'clients.update',
      metadata:
        dto.creditLimit !== undefined
          ? { creditLimit: dto.creditLimit }
          : undefined,
      entityType: 'client',
      entityId: id,
    });
    return client;
  }

  async remove(id: string, user: AuthenticatedUser) {
    await this.findOne(id, user);
    await this.clientsRepository.remove(id);
    await this.auditService.logAction({
      actorId: user.sub,
      action: 'clients.delete',
      entityType: 'client',
      entityId: id,
    });
    return { message: 'Client removed' };
  }

  async getPurchaseHistory(id: string, user: AuthenticatedUser) {
    await this.findOne(id, user);
    return this.clientsRepository.purchaseHistory(id);
  }

  private ensureOwnership(
    client: { createdById: string } | null,
    user: AuthenticatedUser,
  ) {
    if (!client) {
      throw new NotFoundException('Client not found');
    }

    if (
      ![Role.ADMIN, Role.CAIXA].includes(user.role) &&
      client.createdById !== user.sub
    ) {
      throw new ForbiddenException('You do not have access to this client');
    }
  }
}
