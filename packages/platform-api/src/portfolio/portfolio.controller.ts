import {
  Controller, Get, Post, Patch, Put, Delete,
  Param, Body, UseGuards, UsePipes, ValidationPipe,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/auth.guard';
import { Principal } from '../auth/principal.decorator';
import { Principal as PrincipalType } from '../auth/jwt.strategy';
import { IdentityService } from '../identity/identity.service';
import { PortfolioService } from './portfolio.service';
import {
  CreatePortfolioDto,
  UpdatePortfolioDto,
  CreateShowcaseItemDto,
  UpdateShowcaseItemDto,
  ReorderShowcaseItemsDto,
} from './portfolio.dto';

@Controller('portfolios')
@UsePipes(new ValidationPipe({ whitelist: true, transform: true }))
export class PortfolioController {
  constructor(
    private readonly portfolioService: PortfolioService,
    private readonly identityService: IdentityService,
  ) {}

  // --- Public API (no auth) ---

  @Get('public/:slug')
  async findBySlug(@Param('slug') slug: string) {
    return this.portfolioService.findBySlug(slug);
  }

  // --- Authenticated portfolio CRUD ---

  @Get()
  @UseGuards(JwtAuthGuard)
  async list(@Principal() principal: PrincipalType) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.portfolioService.listByUser(user.id);
  }

  @Get(':id')
  @UseGuards(JwtAuthGuard)
  async findOne(@Principal() principal: PrincipalType, @Param('id') id: string) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.portfolioService.findById(id, user.id);
  }

  @Post()
  @UseGuards(JwtAuthGuard)
  async create(
    @Principal() principal: PrincipalType,
    @Body() dto: CreatePortfolioDto,
  ) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.portfolioService.create(user.id, dto);
  }

  @Patch(':id')
  @UseGuards(JwtAuthGuard)
  async update(
    @Principal() principal: PrincipalType,
    @Param('id') id: string,
    @Body() dto: UpdatePortfolioDto,
  ) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.portfolioService.update(id, user.id, dto);
  }

  @Patch(':id/publish')
  @UseGuards(JwtAuthGuard)
  async publish(@Principal() principal: PrincipalType, @Param('id') id: string) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.portfolioService.publish(id, user.id);
  }

  @Patch(':id/unpublish')
  @UseGuards(JwtAuthGuard)
  async unpublish(@Principal() principal: PrincipalType, @Param('id') id: string) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.portfolioService.unpublish(id, user.id);
  }

  @Delete(':id')
  @UseGuards(JwtAuthGuard)
  async delete(@Principal() principal: PrincipalType, @Param('id') id: string) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.portfolioService.delete(id, user.id);
  }

  // --- Showcase Items ---

  @Get(':id/items')
  @UseGuards(JwtAuthGuard)
  async listItems(@Principal() principal: PrincipalType, @Param('id') id: string) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.portfolioService.getShowcaseItems(id, user.id);
  }

  @Post(':id/items')
  @UseGuards(JwtAuthGuard)
  async addItem(
    @Principal() principal: PrincipalType,
    @Param('id') id: string,
    @Body() dto: CreateShowcaseItemDto,
  ) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.portfolioService.addShowcaseItem(id, user.id, dto);
  }

  @Patch(':id/items/:itemId')
  @UseGuards(JwtAuthGuard)
  async updateItem(
    @Principal() principal: PrincipalType,
    @Param('id') id: string,
    @Param('itemId') itemId: string,
    @Body() dto: UpdateShowcaseItemDto,
  ) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.portfolioService.updateShowcaseItem(id, itemId, user.id, dto);
  }

  @Delete(':id/items/:itemId')
  @UseGuards(JwtAuthGuard)
  async deleteItem(
    @Principal() principal: PrincipalType,
    @Param('id') id: string,
    @Param('itemId') itemId: string,
  ) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.portfolioService.deleteShowcaseItem(id, itemId, user.id);
  }

  @Put(':id/items/reorder')
  @UseGuards(JwtAuthGuard)
  async reorderItems(
    @Principal() principal: PrincipalType,
    @Param('id') id: string,
    @Body() dto: ReorderShowcaseItemsDto,
  ) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.portfolioService.reorderShowcaseItems(id, user.id, dto.itemIds);
  }

  // --- Slug availability check ---

  @Get('slug/check/:slug')
  @UseGuards(JwtAuthGuard)
  async checkSlug(@Param('slug') slug: string) {
    const available = await this.portfolioService.checkSlugAvailability(slug);
    return { slug, available };
  }
}
