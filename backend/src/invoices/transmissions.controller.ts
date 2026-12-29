import { Body, Controller, Get, Post, Param } from '@nestjs/common';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { AuthenticatedUser } from '../common/interfaces/authenticated-user.interface';
import { Role } from '../common/enums/role.enum';
import { IssueDto, CancelDto } from './focus-draft';
import { TransmissionsService } from './transmissions.service';

@Controller('fiscal-transmissions')
@Roles(Role.ADMIN, Role.FISCAL, Role.CAIXA, Role.FINANCEIRO)
export class TransmissionsController {
  constructor(private service: TransmissionsService) {}
  @Get() list(@CurrentUser() user: AuthenticatedUser) {
    return this.service.list(user);
  }
  @Get('draft/:orderId/:model') draft(
    @Param('orderId') id: string,
    @Param('model') model: string,
  ) {
    return this.service.draft(id, model);
  }
  @Post()
  @Roles(Role.ADMIN, Role.FISCAL, Role.CAIXA)
  issue(@Body() dto: IssueDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.issue(dto, user);
  }
  @Post(':id/query')
  @Roles(Role.ADMIN, Role.FISCAL, Role.CAIXA)
  query(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.service.operate(id, user);
  }
  @Post(':id/cancel')
  @Roles(Role.ADMIN, Role.FISCAL)
  cancel(
    @Param('id') id: string,
    @Body() dto: CancelDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.operate(id, user, dto.reason);
  }
  @Get(':id/files/:kind') file(
    @Param('id') id: string,
    @Param('kind') kind: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.download(id, kind, user);
  }
}
