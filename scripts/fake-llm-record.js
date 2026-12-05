#!/usr/bin/env node
// 测试用：把收到的命令行参数记到文件里（核对实际发出去的模型名和努力度），然后照 fake-llm.js 回答。
// 用法（连接的参数模板）："fake-llm-record.js" "记录文件" --model {model} --effort {effort}
const fs = require('fs');
const [file, ...rest] = process.argv.slice(2);
if (file) fs.appendFileSync(file, JSON.stringify(rest) + '\n');
require('./fake-llm.js');
