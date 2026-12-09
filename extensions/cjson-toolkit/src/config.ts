import * as vscode from 'vscode';
import { DEFAULT_OPTIONS, GenerateOptions } from './generator';
import {
  AccessOptions,
  AccessStyle,
  DEFAULT_ACCESS_OPTIONS,
  MissingAction,
  ValueType,
} from './accessor';

/** 从用户设置里读生成选项，缺项用默认值兜底 */
export function readOptions(): GenerateOptions {
  const cfg = vscode.workspace.getConfiguration('cjsonToolkit');
  return {
    rootVar: cfg.get<string>('rootVar', DEFAULT_OPTIONS.rootVar),
    indent: cfg.get<string>('indent', DEFAULT_OPTIONS.indent),
    pointerStyle: cfg.get<'right' | 'left'>('pointerStyle', DEFAULT_OPTIONS.pointerStyle),
    boolStyle: cfg.get<'bool' | 'truefalse'>('boolStyle', DEFAULT_OPTIONS.boolStyle),
    wrapInFunction: cfg.get<boolean>('wrapInFunction', DEFAULT_OPTIONS.wrapInFunction),
    functionName: cfg.get<string>('functionName', DEFAULT_OPTIONS.functionName),
    includeNullCheck: cfg.get<boolean>('includeNullCheck', DEFAULT_OPTIONS.includeNullCheck),
    includeDelete: cfg.get<boolean>('includeDelete', DEFAULT_OPTIONS.includeDelete),
    escapeNonAscii: cfg.get<boolean>('escapeNonAscii', DEFAULT_OPTIONS.escapeNonAscii),
  };
}

/**
 * 取值（功能三）的选项。根变量名、缩进、指针风格、中文转义与生成方向共用同一批设置
 * —— 两边生成的代码经常贴进同一个文件，风格不一致会很难看。
 */
export function readAccessOptions(): AccessOptions {
  const cfg = vscode.workspace.getConfiguration('cjsonToolkit');
  return {
    rootVar: cfg.get<string>('rootVar', DEFAULT_ACCESS_OPTIONS.rootVar),
    indent: cfg.get<string>('indent', DEFAULT_ACCESS_OPTIONS.indent),
    pointerStyle: cfg.get<'right' | 'left'>('pointerStyle', DEFAULT_ACCESS_OPTIONS.pointerStyle),
    escapeNonAscii: cfg.get<boolean>('escapeNonAscii', DEFAULT_ACCESS_OPTIONS.escapeNonAscii),
    caseSensitive: cfg.get<boolean>('accessCaseSensitive', DEFAULT_ACCESS_OPTIONS.caseSensitive),
    style: cfg.get<AccessStyle>('accessStyle', DEFAULT_ACCESS_OPTIONS.style),
    missing: cfg.get<MissingAction>('accessMissing', DEFAULT_ACCESS_OPTIONS.missing),
    returnExpr: cfg.get<string>('accessReturnExpr', DEFAULT_ACCESS_OPTIONS.returnExpr),
    gotoLabel: cfg.get<string>('accessGotoLabel', DEFAULT_ACCESS_OPTIONS.gotoLabel),
    defaultExpr: cfg.get<string>('accessDefaultExpr', DEFAULT_ACCESS_OPTIONS.defaultExpr),
    varName: DEFAULT_ACCESS_OPTIONS.varName,
    type: cfg.get<ValueType>('accessType', DEFAULT_ACCESS_OPTIONS.type),
    arraySize: cfg.get<boolean>('accessArraySize', DEFAULT_ACCESS_OPTIONS.arraySize),
  };
}
