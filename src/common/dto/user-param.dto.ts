import { Matches } from 'class-validator';

export class UserParamDto {
  @Matches(/^[A-Za-z0-9_-]{1,64}$/, {
    message:
      'userId must be 1–64 alphanumeric, underscore, or hyphen characters',
  })
  userId!: string;
}
