# 视觉模型离线对比（feat-022）

此目录只用于离线实验，不调用产品 API、不写 SQLite。

本轮先做 API 连通性；正式图像测试待维护者确认后开始。

- samples/pondphuwin-poster.*：POND PHUWIN 官方票档海报（维护者本地真实图，不入 Git）
- 后续补一张密集报价表，专测长表完整度与列错位。

groundtruth.json 必须由人工按原图填写；不能用模型输出反填。
比较口径：海报图例价格、区→原价映射、漏档数；长表有效行召回、字段错位、partial 截断、耗时及上游 usage。

运行 node probe.mjs 只发送极短文本，不上传图片。
