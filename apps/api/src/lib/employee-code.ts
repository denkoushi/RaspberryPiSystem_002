import { z } from 'zod';

/**
 * 社員コード: 数字4桁か、先頭が0でない数字5桁(派遣・出向者)。
 * 先頭0の5桁は要領書の素材で4桁の番号(例: 開発者番号 9999)と取り違えるため受け付けない。
 */
export const EMPLOYEE_CODE_PATTERN = /^(?:\d{4}|[1-9]\d{4})$/;

export const employeeCodeSchema = z.string().regex(EMPLOYEE_CODE_PATTERN, '社員コードは数字4桁か、先頭が0でない数字5桁である必要があります（例: 0001、99001）');
