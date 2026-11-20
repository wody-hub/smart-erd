package com.smarterd.domain.dictionary.projection;

import static org.assertj.core.api.Assertions.assertThat;

import com.zaxxer.hikari.HikariDataSource;
import jakarta.persistence.Entity;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import javax.sql.DataSource;
import org.hibernate.boot.Metadata;
import org.hibernate.boot.MetadataSources;
import org.hibernate.boot.model.naming.CamelCaseToUnderscoresNamingStrategy;
import org.hibernate.boot.registry.StandardServiceRegistry;
import org.hibernate.boot.registry.StandardServiceRegistryBuilder;
import org.hibernate.boot.spi.MetadataImplementor;
import org.hibernate.cfg.AvailableSettings;
import org.hibernate.tool.schema.spi.SchemaManagementToolCoordinator;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.orm.jpa.hibernate.SpringImplicitNamingStrategy;
import org.springframework.context.annotation.ClassPathScanningCandidateComponentProvider;
import org.springframework.core.io.ClassPathResource;
import org.springframework.core.type.filter.AnnotationTypeFilter;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.jdbc.datasource.init.ScriptUtils;

/**
 * S1: 스키마 추가가 기존 데이터에 무손실·멱등인지 증명한다.
 *
 * <p>이 프로젝트는 Flyway 러너가 없고 Hibernate {@code ddl-auto: update}가 스키마를 만든다. 그래서 두 경로를 모두 검증한다.
 * (1) 앱과 같은 엔티티 매핑으로 앱 기동과 같은 Hibernate 스키마 도구({@code hbm2ddl.auto=update})를 돌려, 행이 있는 레거시 테이블에 새
 * NOT NULL 컬럼이 기본값으로 추가되는지. (2) 운영 수동 적용용 SQL 파일이 레거시 스키마에서 두 번 실행해도 안전하고,
 * 그 결과가 Hibernate 매핑과 맞아 이후 update가 추가 DDL을 만들지 않는지.</p>
 */
class DictionaryProjectionSchemaMigrationTest extends DictionaryIntegrationTestSupport {

    private static final String MIGRATION_SCRIPT = "db/migration/V20261120_01__dictionary_projection.sql";

    @Autowired
    private DataSource appDataSource;

    private String databaseName;
    private DriverManagerDataSource legacyDataSource;
    private JdbcTemplate legacyJdbc;

    @BeforeEach
    void createScratchDatabase() throws java.sql.SQLException {
        databaseName = "dp_legacy_" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
        jdbcTemplate.execute("CREATE DATABASE " + databaseName);
        final var hikari = appDataSource.unwrap(HikariDataSource.class);
        final var baseUrl = Objects.requireNonNull(hikari.getJdbcUrl());
        final var url = baseUrl.replaceFirst("/[^/?]+(\\?|$)", "/" + databaseName + "$1");
        legacyDataSource = new DriverManagerDataSource(url, hikari.getUsername(), hikari.getPassword());
        legacyJdbc = new JdbcTemplate(legacyDataSource);
    }

    @AfterEach
    void dropScratchDatabase() {
        jdbcTemplate.execute("DROP DATABASE IF EXISTS " + databaseName + " WITH (FORCE)");
    }

    @Test
    @DisplayName(
        "Hibernate update: 행이 있는 레거시 테이블에 버전 컬럼이 기본값 0으로 추가되고 데이터는 그대로다 (2회 멱등)"
    )
    void hibernateUpdateUpgradesPopulatedLegacySchemaWithoutDataLoss() {
        createCurrentSchemaThenRevertToLegacy();
        insertLegacyRows();
        final var before = snapshotLegacyData();

        runHibernateSchemaUpdate();
        runHibernateSchemaUpdate();

        assertNewSchemaPresent();
        assertThat(snapshotLegacyData()).isEqualTo(before);
        assertThat(legacyJdbc.queryForList("SELECT version FROM terms", Long.class)).containsOnly(0L);
        assertThat(legacyJdbc.queryForList("SELECT version FROM domains", Long.class)).containsOnly(0L);
        assertThat(legacyJdbc.queryForList("SELECT version FROM words", Long.class)).containsOnly(0L);
        assertThat(legacyJdbc.queryForList("SELECT content_version FROM dictionary_sets", Long.class)).containsOnly(0L);
        assertLegacyUniqueConstraintsKept();
    }

    @Test
    @DisplayName("수동 SQL: 레거시 스키마에 두 번 실행해도 안전하고, 결과가 Hibernate 매핑과 맞아 추가 DDL이 없다")
    void manualScriptIsIdempotentAndMatchesHibernateMapping() throws IOException {
        createCurrentSchemaThenRevertToLegacy();
        insertLegacyRows();
        final var before = snapshotLegacyData();
        assertThat(pendingHibernateDdl())
            .as("sanity: on the legacy schema Hibernate does want to add the version columns")
            .anyMatch((line) -> line.contains("add column version"));

        runMigrationScript();
        runMigrationScript();

        assertNewSchemaPresent();
        assertThat(snapshotLegacyData()).isEqualTo(before);
        assertThat(legacyJdbc.queryForList("SELECT version FROM terms", Long.class)).containsOnly(0L);
        assertLegacyUniqueConstraintsKept();
        assertThat(pendingHibernateDdl())
            .as("Hibernate update must not need further DDL for the projection schema")
            .noneMatch(
                (line) ->
                    line.contains("version") ||
                    line.contains("dictionary_change_logs") ||
                    line.contains("retired_terms")
            );
    }

    @Test
    @DisplayName("앱 스키마(ddl-auto 생성): 새 컬럼은 NOT NULL + 기본값 0")
    void applicationSchemaHasDefaultedVersionColumns() {
        for (final var table : List.of("terms", "domains", "words")) {
            assertThat(columnDefault(jdbcTemplate, table, "version")).as(table).isEqualTo("0");
            assertThat(isNullable(jdbcTemplate, table, "version")).as(table).isEqualTo("NO");
        }
        assertThat(columnDefault(jdbcTemplate, "dictionary_sets", "content_version")).isEqualTo("0");
        assertThat(isNullable(jdbcTemplate, "dictionary_sets", "content_version")).isEqualTo("NO");
    }

    /**
     * 현재 매핑으로 빈 DB에 스키마를 만든 뒤 이번 변경분을 지워 레거시 모양으로 되돌린다.
     */
    private void createCurrentSchemaThenRevertToLegacy() {
        runHibernateSchemaUpdate();
        legacyJdbc.execute("DROP TABLE IF EXISTS dictionary_change_logs");
        legacyJdbc.execute("DROP TABLE IF EXISTS retired_terms");
        for (final var table : List.of("terms", "domains", "words")) {
            legacyJdbc.execute("ALTER TABLE " + table + " DROP COLUMN IF EXISTS version");
        }
        legacyJdbc.execute("ALTER TABLE dictionary_sets DROP COLUMN IF EXISTS content_version");
    }

    /**
     * 레거시 데이터 행을 넣는다.
     */
    private void insertLegacyRows() {
        final var userId = legacyJdbc.queryForObject(
            "INSERT INTO users (login_id, password, name) VALUES ('legacy-user', 'pw', 'Legacy') RETURNING id",
            Long.class
        );
        final var teamId = legacyJdbc.queryForObject(
            "INSERT INTO teams (name, owner_id) VALUES ('legacy-team', ?) RETURNING id",
            Long.class,
            userId
        );
        final var setId = legacyJdbc.queryForObject(
            "INSERT INTO dictionary_sets (name, team_id, is_default) VALUES ('legacy-set', ?, true) RETURNING id",
            Long.class,
            teamId
        );
        final var domainId = legacyJdbc.queryForObject(
            "INSERT INTO domains (logical_name, physical_type, team_id, dictionary_set_id) " +
                "VALUES ('일시_TS', 'TIMESTAMP', ?, ?) RETURNING id",
            Long.class,
            teamId,
            setId
        );
        legacyJdbc.update(
            "INSERT INTO words (logical_name, physical_name, team_id, dictionary_set_id) VALUES " +
                "('등록', 'reg', ?, ?), ('일시', 'dt', ?, ?)",
            teamId,
            setId,
            teamId,
            setId
        );
        legacyJdbc.update(
            "INSERT INTO terms (logical_name, physical_name, team_id, dictionary_set_id, domain_id, description) VALUES " +
                "('등록 일시', 'reg_dt', ?, ?, ?, '레거시'), ('수정 일시', 'legacy_upd_date', ?, ?, NULL, NULL)",
            teamId,
            setId,
            domainId,
            teamId,
            setId
        );
    }

    /**
     * 레거시 컬럼 값 스냅샷.
     *
     * @return 테이블별 행 목록
     */
    private Map<String, List<Map<String, Object>>> snapshotLegacyData() {
        return Map.of(
            "terms",
            legacyJdbc.queryForList(
                "SELECT id, logical_name, physical_name, team_id, dictionary_set_id, domain_id, description " +
                    "FROM terms ORDER BY id"
            ),
            "domains",
            legacyJdbc.queryForList(
                "SELECT id, logical_name, physical_type, dictionary_set_id FROM domains ORDER BY id"
            ),
            "words",
            legacyJdbc.queryForList("SELECT id, logical_name, physical_name, dictionary_set_id FROM words ORDER BY id"),
            "dictionary_sets",
            legacyJdbc.queryForList("SELECT id, name, team_id, is_default FROM dictionary_sets ORDER BY id")
        );
    }

    /**
     * 새 컬럼·테이블이 있는지 단언한다.
     */
    private void assertNewSchemaPresent() {
        for (final var table : List.of("terms", "domains", "words")) {
            assertThat(columnDefault(legacyJdbc, table, "version")).as(table).isEqualTo("0");
            assertThat(isNullable(legacyJdbc, table, "version")).as(table).isEqualTo("NO");
        }
        assertThat(columnDefault(legacyJdbc, "dictionary_sets", "content_version")).isEqualTo("0");
        assertThat(tableExists("dictionary_change_logs")).isTrue();
        assertThat(tableExists("retired_terms")).isTrue();
    }

    /**
     * 세트+논리명 유니크 제약이 그대로인지 단언한다 (소프트 삭제는 묘비 테이블이라 제약을 바꾸지 않는다).
     */
    private void assertLegacyUniqueConstraintsKept() {
        for (final var table : List.of("terms", "domains", "words")) {
            final var uniqueColumnSets = legacyJdbc.queryForList(
                """
                SELECT string_agg(a.attname, ',' ORDER BY a.attname)
                FROM pg_constraint c
                JOIN pg_class t ON t.oid = c.conrelid
                JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = ANY (c.conkey)
                WHERE t.relname = ? AND c.contype = 'u'
                GROUP BY c.oid
                """,
                String.class,
                table
            );
            assertThat(uniqueColumnSets).as(table).contains("dictionary_set_id,logical_name");
        }
    }

    /**
     * 앱 기동과 같은 Hibernate 스키마 도구로 update를 실행한다.
     *
     * <p>앱과 마찬가지로 DDL 실패는 로그만 남고 계속 진행된다(예: 기본값 없는 NOT NULL 컬럼 추가 시
     * "contains null values"). 그래서 실패는 이후 스키마 단언으로 잡는다.</p>
     */
    private void runHibernateSchemaUpdate() {
        final var settings = new HashMap<String, Object>();
        settings.put(AvailableSettings.HBM2DDL_AUTO, "update");
        runSchemaTool(settings);
    }

    /**
     * Hibernate update가 지금 DB에 실행하려는 DDL을 스크립트로만 뽑는다.
     *
     * @return DDL 줄 목록
     * @throws IOException 임시 파일 처리 실패
     */
    private List<String> pendingHibernateDdl() throws IOException {
        final var output = Files.createTempFile("dp-schema-update", ".sql");
        try {
            final var settings = new HashMap<String, Object>();
            settings.put(AvailableSettings.JAKARTA_HBM2DDL_DATABASE_ACTION, "none");
            settings.put(AvailableSettings.JAKARTA_HBM2DDL_SCRIPTS_ACTION, "update");
            settings.put(AvailableSettings.JAKARTA_HBM2DDL_SCRIPTS_CREATE_TARGET, output.toString());
            runSchemaTool(settings);
            return Files.readAllLines(output, StandardCharsets.UTF_8);
        } finally {
            Files.deleteIfExists(output);
        }
    }

    /**
     * 주어진 설정으로 Hibernate 스키마 도구를 실행한다.
     *
     * @param settings 스키마 도구 설정
     */
    private void runSchemaTool(Map<String, Object> settings) {
        try (var registry = buildRegistry()) {
            SchemaManagementToolCoordinator.process(
                (MetadataImplementor) buildMetadata(registry),
                registry,
                settings,
                (action) -> {}
            );
        }
    }

    /**
     * 수동 마이그레이션 SQL을 실행한다.
     */
    private void runMigrationScript() {
        try (var connection = legacyDataSource.getConnection()) {
            ScriptUtils.executeSqlScript(connection, new ClassPathResource(MIGRATION_SCRIPT));
        } catch (java.sql.SQLException e) {
            throw new IllegalStateException(e);
        }
    }

    /**
     * 임시 DB 접속용 Hibernate 서비스 레지스트리.
     *
     * @return 레지스트리
     */
    private StandardServiceRegistry buildRegistry() {
        return new StandardServiceRegistryBuilder()
            .applySetting(AvailableSettings.JAKARTA_JDBC_URL, legacyDataSource.getUrl())
            .applySetting(AvailableSettings.JAKARTA_JDBC_USER, legacyDataSource.getUsername())
            .applySetting(AvailableSettings.JAKARTA_JDBC_PASSWORD, legacyDataSource.getPassword())
            .build();
    }

    /**
     * 앱과 같은 엔티티 집합과 Spring Boot 기본 명명 전략으로 메타데이터를 만든다.
     *
     * @param registry 서비스 레지스트리
     * @return 메타데이터
     */
    private Metadata buildMetadata(StandardServiceRegistry registry) {
        final var sources = new MetadataSources(registry);
        final var scanner = new ClassPathScanningCandidateComponentProvider(false);
        scanner.addIncludeFilter(new AnnotationTypeFilter(Entity.class));
        for (final var candidate : scanner.findCandidateComponents("com.smarterd")) {
            sources.addAnnotatedClassName(candidate.getBeanClassName());
        }
        return sources
            .getMetadataBuilder()
            .applyImplicitNamingStrategy(new SpringImplicitNamingStrategy())
            .applyPhysicalNamingStrategy(new CamelCaseToUnderscoresNamingStrategy())
            .build();
    }

    /**
     * 컬럼 기본값 표현식.
     *
     * @param jdbc   JDBC 템플릿
     * @param table  테이블
     * @param column 컬럼
     * @return 기본값 (없으면 null)
     */
    private static String columnDefault(JdbcTemplate jdbc, String table, String column) {
        return jdbc
            .queryForList(
                "SELECT column_default FROM information_schema.columns " +
                    "WHERE table_schema = current_schema() AND table_name = ? AND column_name = ?",
                String.class,
                table,
                column
            )
            .stream()
            .findFirst()
            .orElse(null);
    }

    /**
     * 컬럼 NULL 허용 여부.
     *
     * @param jdbc   JDBC 템플릿
     * @param table  테이블
     * @param column 컬럼
     * @return YES/NO (없으면 null)
     */
    private static String isNullable(JdbcTemplate jdbc, String table, String column) {
        return jdbc
            .queryForList(
                "SELECT is_nullable FROM information_schema.columns " +
                    "WHERE table_schema = current_schema() AND table_name = ? AND column_name = ?",
                String.class,
                table,
                column
            )
            .stream()
            .findFirst()
            .orElse(null);
    }

    /**
     * 테이블 존재 여부.
     *
     * @param table 테이블
     * @return 존재하면 true
     */
    private boolean tableExists(String table) {
        return Boolean.TRUE.equals(
            legacyJdbc.queryForObject(
                "SELECT EXISTS (SELECT 1 FROM information_schema.tables " +
                    "WHERE table_schema = current_schema() AND table_name = ?)",
                Boolean.class,
                table
            )
        );
    }

    /**
     * 수동 SQL 파일이 저장소에 있는지 (클래스패스와 별개로 소스 위치) 확인한다.
     */
    @Test
    void migrationScriptFollowsNamingConvention() {
        assertThat(Path.of("src/main/resources/" + MIGRATION_SCRIPT)).exists();
    }
}
