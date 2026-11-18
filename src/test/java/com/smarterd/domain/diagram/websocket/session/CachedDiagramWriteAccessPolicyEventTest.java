package com.smarterd.domain.diagram.websocket.session;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.smarterd.domain.team.event.TeamMembershipChangedEvent;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.context.annotation.AnnotationConfigApplicationContext;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.annotation.EnableTransactionManagement;
import org.springframework.transaction.support.AbstractPlatformTransactionManager;
import org.springframework.transaction.support.DefaultTransactionStatus;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * {@code @TransactionalEventListener(AFTER_COMMIT, fallbackExecution=true)} 동작을 실제 Spring 이벤트 인프라로 검증한다.
 */
class CachedDiagramWriteAccessPolicyEventTest {

    private static final DiagramWriteAccessResolver RESOLVER = mock(DiagramWriteAccessResolver.class);

    private AnnotationConfigApplicationContext context;
    private CachedDiagramWriteAccessPolicy policy;
    private TransactionTemplate transactionTemplate;

    @BeforeEach
    void setUp() {
        org.mockito.Mockito.reset(RESOLVER);
        context = new AnnotationConfigApplicationContext(TestConfig.class);
        policy = context.getBean(CachedDiagramWriteAccessPolicy.class);
        transactionTemplate = new TransactionTemplate(context.getBean(PlatformTransactionManager.class));
        // 처음에는 허용, 이후 재조회되면 거부 (강등 후 상황)
        when(RESOLVER.resolve(1L, "10"))
            .thenReturn(new WriteAccessVerdict(true, 5L))
            .thenReturn(new WriteAccessVerdict(false, 5L));
        assertThat(policy.canWrite(1L, "10")).isTrue();
    }

    @AfterEach
    void tearDown() {
        context.close();
    }

    @Test
    @DisplayName("커밋되면 AFTER_COMMIT에 무효화되어 다음 검사가 재조회·거부된다")
    void commit_invalidates() {
        transactionTemplate.executeWithoutResult((status) -> context.publishEvent(new TeamMembershipChangedEvent(5L)));

        assertThat(policy.canWrite(1L, "10")).isFalse();
        verify(RESOLVER, times(2)).resolve(1L, "10");
    }

    @Test
    @DisplayName("롤백되면 무효화하지 않는다 (롤백된 변경으로 캐시를 흔들지 않는다)")
    void rollback_doesNotInvalidate() {
        transactionTemplate.executeWithoutResult((status) -> {
            context.publishEvent(new TeamMembershipChangedEvent(5L));
            status.setRollbackOnly();
        });

        assertThat(policy.canWrite(1L, "10")).isTrue();
        verify(RESOLVER, times(1)).resolve(1L, "10");
    }

    @Test
    @DisplayName("트랜잭션 밖에서 발행해도(fallbackExecution) 즉시 무효화된다")
    void noTransaction_invalidatesViaFallback() {
        context.publishEvent(new TeamMembershipChangedEvent(5L));

        assertThat(policy.canWrite(1L, "10")).isFalse();
        verify(RESOLVER, times(2)).resolve(1L, "10");
    }

    @Test
    @DisplayName("다른 팀의 커밋 이벤트는 이 팀 항목을 건드리지 않는다")
    void otherTeamCommit_doesNotInvalidate() {
        transactionTemplate.executeWithoutResult((status) -> context.publishEvent(new TeamMembershipChangedEvent(99L)));

        assertThat(policy.canWrite(1L, "10")).isTrue();
        verify(RESOLVER, times(1)).resolve(1L, "10");
    }

    @Configuration
    @EnableTransactionManagement
    static class TestConfig {

        @Bean
        PlatformTransactionManager transactionManager() {
            return new NoOpTransactionManager();
        }

        @Bean
        CachedDiagramWriteAccessPolicy policy() {
            return new CachedDiagramWriteAccessPolicy(RESOLVER);
        }
    }

    /** 자원 없이 동기화(콜백)만 제공하는 최소 트랜잭션 매니저. */
    static class NoOpTransactionManager extends AbstractPlatformTransactionManager {

        @Override
        protected Object doGetTransaction() {
            return new Object();
        }

        @Override
        protected void doBegin(Object transaction, TransactionDefinition definition) {}

        @Override
        protected void doCommit(DefaultTransactionStatus status) {}

        @Override
        protected void doRollback(DefaultTransactionStatus status) {}
    }
}
