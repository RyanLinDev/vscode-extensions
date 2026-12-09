'use strict';

/**
 * 往返测试用的样本。每个样本：
 *   name      测试名
 *   json      输入（用字符串形式，方便塞注释/尾逗号这类非标准写法）
 *   expected  期望的 JSON 结构（不填则等于 JSON.parse(json)）
 *   options   该样本专属的生成选项
 *   tolerance 数字比较的相对容差（默认 1e-12）
 *   warnings  期望的提醒条数
 */
module.exports = [
  {
    name: '标量全家桶',
    json: '{"s":"hello","empty":"","n":42,"neg":-7,"f":-3.5,"e":1e3,"t":true,"f2":false,"nil":null}',
  },
  {
    name: '嵌套对象 + 数组',
    json: '{"can":{"bitrate":500000,"node_id":2},"tags":["a","b","c"],"matrix":[[1,2],[3,4]]}',
  },
  {
    name: 'LLM 请求体（真实形状）',
    json: JSON.stringify({
      model: 'glm-4-flash',
      messages: [
        { role: 'system', content: '你是嵌入式助手' },
        { role: 'user', content: '讲个关于 CAN 总线的冷笑话' },
      ],
      stream: true,
      temperature: 1,
    }, null, 2),
  },
  {
    name: '中文键值 / 引号 / 反斜杠 / 换行 / emoji',
    json: '{"温度":25.5,"remark":"引号\\" 反斜杠\\\\ 换行\\n 制表\\t 结束","emoji":"😀","list":[{"温度":1},{"湿度":2}]}',
  },
  {
    name: '控制字符（\\x 转义必须断开字面量）',
    json: '{"ctrl":"\\u0001A\\u001fB","bell":"\\u0007","del":"\\u007f End"}',
  },
  {
    name: '空对象 / 空数组 / 空键名 / 数字零',
    json: '{"obj":{},"arr":[],"":"空键名的值","zero":0,"negzero":-0.0}',
  },
  {
    name: '大整数（超过 double 精度，需提醒 + 容差比较）',
    json: '{"big":12345678901234567890,"int32":2147483647,"small":1.5e-7,"tenth":0.1}',
    tolerance: 1e-9,
    warnings: 1,
  },
  {
    name: '宽松模式：注释 / 尾逗号 / 无引号键 / 单引号',
    json: [
      '{',
      '  // 从日志里抄出来的，带注释',
      '  device: \'lcd-dashboard\',',
      '  count: 3,',
      '  /* 块注释 */',
      '}',
    ].join('\n'),
    expected: { device: 'lcd-dashboard', count: 3 },
  },
  {
    name: '根是数组',
    json: '[1,"two",true,null,{"k":"v"},[1,2]]',
  },
  {
    name: '根是标量字符串',
    json: '"just a string"',
  },
  {
    name: '根是标量数字',
    json: '42.5',
  },
];
