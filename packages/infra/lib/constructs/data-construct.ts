import { Construct } from "constructs";
import * as cdk from "aws-cdk-lib";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as rds from "aws-cdk-lib/aws-rds";
import * as elasticache from "aws-cdk-lib/aws-elasticache";

export interface DataConstructProps {
  readonly vpc: ec2.IVpc;
  readonly rdsSg: ec2.ISecurityGroup;
  readonly redisSg: ec2.ISecurityGroup;
  readonly environment: string;
}

export class DataConstruct extends Construct {
  public readonly database: rds.DatabaseInstance;
  public readonly dbSecret: cdk.aws_secretsmanager.ISecret;
  public readonly redisEndpoint: string;
  public readonly redisPort: string;

  constructor(scope: Construct, id: string, props: DataConstructProps) {
    super(scope, id);

    // RDS PostgreSQL 16, db.t4g.medium, isolated subnets, encrypted
    this.database = new rds.DatabaseInstance(this, "Database", {
      engine: rds.DatabaseInstanceEngine.postgres({
        version: rds.PostgresEngineVersion.VER_16_3,
      }),
      instanceType: ec2.InstanceType.of(ec2.InstanceClass.T4G, ec2.InstanceSize.MEDIUM),
      vpc: props.vpc,
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_ISOLATED },
      securityGroups: [props.rdsSg],
      multiAz: false,
      allocatedStorage: 20,
      maxAllocatedStorage: 100,
      databaseName: "awsdebut",
      credentials: rds.Credentials.fromGeneratedSecret("awsdebut_admin", {
        secretName: "aws-debut/rds-credentials",
      }),
      storageEncrypted: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
      deletionProtection: true,
      backupRetention: cdk.Duration.days(7),
      preferredBackupWindow: "03:00-04:00",
      preferredMaintenanceWindow: "sun:04:00-sun:05:00",
      enablePerformanceInsights: true,
      performanceInsightRetention: rds.PerformanceInsightRetention.DEFAULT,
      monitoringInterval: cdk.Duration.seconds(60),
      cloudwatchLogsExports: ["postgresql"],
      parameterGroup: new rds.ParameterGroup(this, "DbParams", {
        engine: rds.DatabaseInstanceEngine.postgres({
          version: rds.PostgresEngineVersion.VER_16_3,
        }),
        parameters: {
          "log_statement": "ddl",
          "log_min_duration_statement": "1000",
          "shared_preload_libraries": "pg_stat_statements",
        },
      }),
    });

    this.dbSecret = this.database.secret!;

    // ElastiCache Redis 7.x — Serverless (cache.t4g.micro equivalent)
    const redisSubnetGroup = new elasticache.CfnSubnetGroup(this, "RedisSubnetGroup", {
      description: "Redis subnet group (isolated subnets)",
      subnetIds: props.vpc.selectSubnets({ subnetType: ec2.SubnetType.PRIVATE_ISOLATED }).subnetIds,
      cacheSubnetGroupName: `aws-debut-${props.environment}-redis`,
    });

    const redisCluster = new elasticache.CfnCacheCluster(this, "RedisCluster", {
      clusterName: `aws-debut-${props.environment}`,
      engine: "redis",
      engineVersion: "7.1",
      cacheNodeType: "cache.t4g.micro",
      numCacheNodes: 1,
      cacheSubnetGroupName: redisSubnetGroup.cacheSubnetGroupName!,
      vpcSecurityGroupIds: [props.redisSg.securityGroupId],
      transitEncryptionEnabled: true,
      port: 6379,
      autoMinorVersionUpgrade: true,
      snapshotRetentionLimit: 1,
    });

    redisCluster.addDependency(redisSubnetGroup);

    this.redisEndpoint = redisCluster.attrRedisEndpointAddress;
    this.redisPort = redisCluster.attrRedisEndpointPort;
  }
}
