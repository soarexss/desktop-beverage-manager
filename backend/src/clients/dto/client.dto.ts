import { IsEntityId } from '../../common/dto/entity-id';
import { PartialType } from '@nestjs/swagger';
import {
  IsEmail,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  Max,
  Min,
} from 'class-validator';

export class CreateClientDto {
  @IsString()
  tradeName!: string;

  @IsString()
  legalName!: string;

  @IsString()
  @MaxLength(18)
  document!: string;

  @IsOptional()
  @IsEmail()
  email?: string;

  @IsOptional()
  @IsString()
  phone?: string;

  @IsString()
  address!: string;

  @IsOptional()
  @IsEntityId()
  cityId?: string;

  @IsOptional()
  @IsEntityId()
  activityProfileId?: string;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(9999999999.99)
  creditLimit?: number;

  @IsOptional()
  @IsString()
  status?: string;

  @IsOptional()
  @IsString()
  notes?: string;
}

export class UpdateClientDto extends PartialType(CreateClientDto) {}

export class ClientPurchaseHistoryQueryDto {
  @IsOptional()
  @IsEntityId()
  sellerId?: string;
}
